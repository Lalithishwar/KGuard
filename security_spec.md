# KinGuard Firestore Security Specification

## 1. Data Invariants

1. **Zero-Trust Pairing Access**: A `pairings/{pairingId}` document uses a 32-character hex ID derived from the 6-digit code and auto-generated password. Only authenticated users with verified emails may create or claim a pairing.
2. **Terminal State Locking**: Once a child (or parent) sets `status: 'revoked'` ("Stop Supervision"), the pairing becomes permanently terminal—no further updates to the pairing, telemetry, contacts, or signals are allowed.
3. **Master Gate Permission Enforcement**:
   - Subcollection `telemetry` is readable by Parent only while `status == 'paired'` AND `allowLocation == true`. Only `childUid` may write telemetry, and only while `allowLocation == true`.
   - Subcollection `contacts` is readable by Parent only while `status == 'paired'` AND `allowContacts == true`. Only `childUid` may create/update/delete contacts.
   - Subcollection `signals` allows Parent to send `type == 'ring'` only while `status == 'paired'` AND `allowRing == true`, and Child to send `type in ['checkin', 'sos']` only while `status == 'paired'` AND `allowCheckIn == true`.
4. **Immutable Ownership & Timestamps**: `parentUid`, `codeHint`, and `createdAt` are immutable after creation. All `createdAt` and `updatedAt` timestamps must match `request.time`.
5. **PII Isolation**: No phone numbers or contacts are stored on the root `pairings` document; contacts live exclusively inside `pairings/{pairingId}/contacts` gated behind `status == 'paired'` and `allowContacts == true`.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Malicious Payload / Action | Expected Result |
|---|--------------|-------------|----------------------------|-----------------|
| 1 | **Unauthenticated Read** | `pairings/{id}` | Unauthenticated `get` | `PERMISSION_DENIED` |
| 2 | **Unverified Email Write** | `pairings/{id}` | Signed-in user with `email_verified: false` creating pairing | `PERMISSION_DENIED` |
| 3 | **Identity Spoofing on Create** | `pairings/{id}` | Create with `parentUid: "other_user"` != `request.auth.uid` | `PERMISSION_DENIED` |
| 4 | **Shadow / Ghost Field Injection** | `pairings/{id}` | Create or update including unexpected field `isAdmin: true` | `PERMISSION_DENIED` |
| 5 | **ID Poisoning (Oversized ID)** | `pairings/<200-char-id>` | Create with 200-char invalid document ID | `PERMISSION_DENIED` |
| 6 | **Blanket List Scraping** | `pairings` | `list` query without scoping to own `parentUid` or `childUid` | `PERMISSION_DENIED` |
| 7 | **Parent Hijacking Permissions** | `pairings/{id}` | Parent attempts to set `allowLocation: true` on a paired session | `PERMISSION_DENIED` |
| 8 | **Terminal State Resurrection** | `pairings/{id}` | Attempt to change `status: 'revoked'` back to `'paired'` | `PERMISSION_DENIED` |
| 9 | **Timestamp Forgery** | `pairings/{id}` | Create with client-forged `createdAt` != `request.time` | `PERMISSION_DENIED` |
| 10 | **Revoked Location Snooping** | `pairings/{id}/telemetry/live` | Parent reads location when `allowLocation == false` or `status == 'revoked'` | `PERMISSION_DENIED` |
| 11 | **Unauthorized Contact Read** | `pairings/{id}/contacts/{cid}` | Third party or parent with `allowContacts == false` reads contacts | `PERMISSION_DENIED` |
| 12 | **Unauthorized Remote Ring** | `pairings/{id}/signals/{sid}` | Parent sends `type: 'ring'` when `allowRing == false` or oversized message (500 chars) | `PERMISSION_DENIED` |
