import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  setPersistence,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import {
  APK_AUTH_BRIDGE_URL,
  isNativeAndroidApk,
  startNativeGoogleSignIn,
} from './nativeAndroidBridge';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function createPersistentDb(): Firestore {
  const inAndroidApk = isNativeAndroidApk();
  try {
    return initializeFirestore(
      app,
      {
        ...(inAndroidApk
          ? { experimentalForceLongPolling: true }
          : { experimentalAutoDetectLongPolling: true }),
        localCache: persistentLocalCache({
          tabManager: inAndroidApk
            ? persistentSingleTabManager({ forceOwnership: true })
            : persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createPersistentDb();
export const auth = getAuth(app);

// Keep user permanently signed in across browser closes and phone restarts until explicit Sign Out
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to default persistence if storage is restricted
});

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
void getRedirectResult(auth).catch(() => {
  // Redirect sign-in errors are surfaced on interactive sign-in
});

export async function signInWithGoogle() {
  // Inside compiled KinGuard.apk (Android WebView), Firebase popup/redirect fails because
  // localhost is unauthorized & Google blocks WebView OAuth. Launch real Chrome to our
  // authorized KinGuard bridge URL, which returns signed Google tokens via kinguard://auth.
  if (isNativeAndroidApk()) {
    const launched = startNativeGoogleSignIn(APK_AUTH_BRIDGE_URL);
    if (launched) {
      return null;
    }
  }

  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const code = (error as { code?: string })?.code ?? '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw error;
  }
}

export async function completeNativeGoogleCredential(idToken: string, accessToken: string) {
  const credential = GoogleAuthProvider.credential(idToken || null, accessToken || null);
  return signInWithCredential(auth, credential);
}

export async function signOutUser() {
  return signOut(auth);
}
