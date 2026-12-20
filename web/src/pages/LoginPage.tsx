import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, ShieldCheck } from "lucide-react";
import type { AuthConfigResponse } from "../types";
import { ApiError, devLogin } from "../lib/api";
import { LogoMark } from "../components/Logo";
import { Spinner } from "../components/Ui";

export function LoginPage({ config }: { config: AuthConfigResponse }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDev = config.mode === "dev";

  async function handleSignIn(): Promise<void> {
    setError(null);
    if (!isDev) {
      window.location.assign("/api/auth/login");
      return;
    }
    setPending(true);
    try {
      await devLogin();
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="login-shell">
      <section className="login-story">
        <div className="login-brand">
          <LogoMark size={42} />
          <span>
            <strong>Harbor</strong>
            <small>Private finance</small>
          </span>
        </div>

        <div className="login-story-copy">
          <p className="eyebrow eyebrow-light">A QUIET PLACE FOR YOUR FINANCES</p>
          <h1>A clear view of your money.<br />On your own terms.</h1>
          <p>
            Harbor brings your accounts together, reads the numbers carefully, and helps you think through what comes next. It never moves money.
          </p>
        </div>

        <ul className="login-points">
          <li><Check size={16} /> Reads only — no transfers, trades, or bill pay</li>
          <li><Check size={16} /> Runs on your own network, not a public cloud</li>
          <li><Check size={16} /> No ads, trackers, or data brokers</li>
        </ul>

        <p className="login-footnote">Built for one household. Kept on hardware you control.</p>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <div className="login-card-mark">
            <ShieldCheck size={19} />
          </div>
          <p className="eyebrow">{isDev ? "LOCAL DEVELOPMENT" : "PRIVATE ACCESS"}</p>
          <h2>Sign in to Harbor</h2>
          <p className="login-card-copy">
            {isDev
              ? "Development login is enabled. The app is using synthetic demo data unless you add manual accounts. This sign-in method is refused in production."
              : "You will be redirected to " + config.providerName + " to sign in with your passkey, then brought back here."}
          </p>

          {error ? <p className="form-error" role="alert">{error}</p> : null}

          <button className="btn btn-primary btn-wide" type="button" onClick={() => void handleSignIn()} disabled={pending}>
            {pending ? <Spinner size={16} light /> : <ArrowRight size={16} />}
            {isDev ? "Continue as local developer" : "Continue with " + config.providerName}
          </button>

          {isDev ? (
            <div className="dev-note">
              <strong>Development mode</strong>
              <span>No passkey is required locally. Production requires OIDC passkey authentication.</span>
            </div>
          ) : null}

          <p className="login-legal">Harbor is read-only. It can never transfer money, place trades, or change an account.</p>
        </div>
      </section>
    </div>
  );
}
