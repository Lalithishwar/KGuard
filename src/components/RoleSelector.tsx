import React from 'react';
import {
  ShieldCheck,
  Smartphone,
  MapPin,
  Users,
  BellRing,
  Hand,
  ArrowRight,
  Cloud,
  Laptop,
  Play,
} from 'lucide-react';
import type { DeviceRole, SyncMode } from '../types';

interface RoleSelectorProps {
  syncMode: SyncMode;
  userEmail: string | null;
  onSelectRole: (role: DeviceRole) => void;
  onSignIn: () => void;
  onOpenDemo: (role: DeviceRole) => void;
  authLoading: boolean;
}

export const RoleSelector: React.FC<RoleSelectorProps> = ({
  syncMode,
  userEmail,
  onSelectRole,
  onSignIn,
  onOpenDemo,
  authLoading,
}) => {
  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 lg:py-16">
      <div className="grid lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        {/* Left Column: Mission & Value Context */}
        <div className="lg:col-span-5 flex flex-col justify-between space-y-8">
          <div className="space-y-5">
            <p className="text-xs font-medium text-[#0D6E6E] tracking-wide">
              100% Free Forever · Zero Subscription · Consent-First
            </p>
            <h1 className="text-3xl sm:text-4xl lg:text-[2.6rem] font-bold tracking-tight text-[#111827] leading-[1.15]">
              One app for both devices. Built for child safety, never spyware.
            </h1>
            <p className="text-base text-[#4B5563] leading-relaxed">
              Pair a Parent device and Child device in seconds using a 6-digit code and auto-generated
              password. Your child chooses every permission during setup and can stop supervision at
              any time.
            </p>
          </div>

          <div className="space-y-4 border-t border-[#E5E9F0] pt-6">
            <h2 className="text-sm font-semibold text-[#111827]">
              Android Play Protect-compliant safety · 100% Free
            </h2>
            <ul className="space-y-3 text-sm text-[#4B5563]">
              <li className="flex items-start gap-3">
                <MapPin className="w-4 h-4 text-[#0D6E6E] mt-0.5 shrink-0" />
                <span>Live GPS map, Safe Zones, contacts directory &amp; loud remote ring</span>
              </li>
              <li className="flex items-start gap-3">
                <Users className="w-4 h-4 text-[#0D6E6E] mt-0.5 shrink-0" />
                <span>App usage analytics, new-install alerts, app hiding &amp; daily time limits</span>
              </li>
              <li className="flex items-start gap-3">
                <BellRing className="w-4 h-4 text-[#0D6E6E] mt-0.5 shrink-0" />
                <span>Scam &amp; threat message alerts on First Page · normal texts auto-delete in 7 days</span>
              </li>
              <li className="flex items-start gap-3">
                <Hand className="w-4 h-4 text-[#0D6E6E] mt-0.5 shrink-0" />
                <span>Child-granted folder access &amp; Guardian PIN Anti-Tamper protection</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Right Column: Primary Action — Who is using this device? */}
        <div className="lg:col-span-7 flex flex-col justify-between bg-white border border-[#E5E9F0] rounded-2xl p-6 sm:p-8 gap-6">
          <div className="space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-xl sm:text-2xl font-bold text-[#111827]">
                Who is using this device?
              </h2>
              <p className="text-sm text-[#4B5563]">
                Open KinGuard on two devices and choose the matching role on each.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              {/* Parent Role Button */}
              <button
                type="button"
                onClick={() => onSelectRole('parent')}
                className="group text-left min-h-[210px] flex flex-col justify-between p-5 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] hover:border-[#0D6E6E] hover:bg-[#F2FAFA] transition-colors cursor-pointer"
              >
                <div className="space-y-3.5">
                  <div className="w-11 h-11 rounded-xl bg-[#0D6E6E] text-white flex items-center justify-center">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-lg font-semibold text-[#111827]">I am a Parent</div>
                    <p className="text-sm text-[#4B5563] leading-relaxed">
                      Generate a 6-digit pairing code &amp; password, view live map, contacts, and ring
                      child&rsquo;s phone.
                    </p>
                  </div>
                </div>
                <div className="pt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-[#0D6E6E]">
                  <span>Continue as Parent</span>
                  <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                </div>
              </button>

              {/* Child Role Button */}
              <button
                type="button"
                onClick={() => onSelectRole('child')}
                className="group text-left min-h-[210px] flex flex-col justify-between p-5 rounded-xl border border-[#E5E9F0] bg-[#FAFBFD] hover:border-[#0D6E6E] hover:bg-[#F2FAFA] transition-colors cursor-pointer"
              >
                <div className="space-y-3.5">
                  <div className="w-11 h-11 rounded-xl bg-[#1F2937] text-white flex items-center justify-center">
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-lg font-semibold text-[#111827]">I am a Child</div>
                    <p className="text-sm text-[#4B5563] leading-relaxed">
                      Enter parent&rsquo;s code &amp; password, choose which permissions to allow, and
                      stop supervision anytime.
                    </p>
                  </div>
                </div>
                <div className="pt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-[#111827] group-hover:text-[#0D6E6E]">
                  <span>Continue as Child</span>
                  <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                </div>
              </button>
            </div>
          </div>

          {/* Sync Mode & Instant Preview Row */}
          <div className="pt-4 border-t border-[#E5E9F0] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-2.5 text-xs text-[#4B5563]">
              {syncMode === 'cloud' ? (
                <>
                  <Cloud className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
                  <span>
                    <strong className="font-medium text-[#111827]">
                      Global Internet Cloud Sync active
                    </strong>{' '}
                    ({userEmail}). Works on different networks (4G/5G or separate Wi-Fi) at any
                    distance — no same Wi-Fi needed.
                  </span>
                </>
              ) : (
                <>
                  <Laptop className="w-4 h-4 text-[#0D6E6E] shrink-0 mt-0.5" />
                  <span>
                    <strong className="font-medium text-[#111827]">Local Two-Tab Mode active.</strong>{' '}
                    To connect two phones on different internet networks &amp; locations (4G/5G or
                    different Wi-Fi),{' '}
                    <button
                      type="button"
                      disabled={authLoading}
                      onClick={onSignIn}
                      className="underline font-semibold text-[#0D6E6E] hover:text-[#0B5A5A] cursor-pointer"
                    >
                      sign in with Google
                    </button>{' '}
                    on both phones.
                  </span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => onOpenDemo('parent')}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#D1D5DB] text-xs font-medium text-[#1F2937] hover:bg-[#F3F4F6] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 text-[#0D6E6E]" />
              Preview Paired Dashboard
            </button>
          </div>
        </div>
      </div>
    </main>
  );
};
