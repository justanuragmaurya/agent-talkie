import { SignInError } from "@repo/shared";
import { Navigate, useSearchParams } from "react-router";
import { useMe } from "../lib/queries";

const MESSAGES: Record<SignInError, string> = {
  domain: "That Google account is not part of our organisation. Sign in with your work account.",
  unverified: "Google has not verified that account's email address.",
  deactivated: "Your account has been deactivated. Ask an admin to reactivate it.",
  state: "The sign-in link expired or was already used. Please try again.",
  cancelled: "Sign-in was cancelled.",
  failed: "Sign-in failed. Please try again.",
};

export function SignIn() {
  const [params] = useSearchParams();
  const me = useMe();
  const returnTo = params.get("returnTo") ?? "/";
  const error = SignInError.safeParse(params.get("error"));

  if (me.data) return <Navigate to={returnTo} replace />;

  return (
    <div className="flex min-h-dvh items-center justify-center bg-zinc-50 px-4 dark:bg-zinc-950">
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <img src="/favicon.svg" alt="" className="mx-auto size-10" />
        <h1 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-zinc-100">Sign in to Agent Hub</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Use your work Google account.</p>
        {error.success && (
          <p role="alert" className="mt-5 rounded-md bg-red-50 px-3 py-2 text-left text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
            {MESSAGES[error.data]}
          </p>
        )}
        <a
          href={`/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`}
          className="mt-6 inline-flex h-10 w-full items-center justify-center gap-2 rounded-md border border-zinc-300 bg-white text-sm font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
        >
          <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
            <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
          </svg>
          Sign in with Google
        </a>
      </div>
    </div>
  );
}
