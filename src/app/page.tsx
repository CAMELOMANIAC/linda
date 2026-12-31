import { LindaApp } from "@/components/calendar/LindaApp";
import { StartScreen } from "@/components/onboarding/StartScreen";
import { WorkspaceScreen } from "@/components/onboarding/WorkspaceScreen";
import { getSession, toPublicSession } from "@/lib/session";

export const dynamic = "force-dynamic";

interface HomePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const [session, resolvedParams] = await Promise.all([
    getSession({ refresh: false }),
    searchParams,
  ]);
  const publicSession = toPublicSession(session);
  const rawError = resolvedParams?.error;
  const initialError = Array.isArray(rawError) ? rawError[0] : rawError || null;

  if (!publicSession.authenticated) {
    return (
      <StartScreen
        oauthConfigured={publicSession.oauthConfigured}
        initialError={initialError}
      />
    );
  }

  if (!publicSession.repo) {
    return <WorkspaceScreen session={publicSession} />;
  }

  // The key reloads everything when the user switches to another repository.
  return (
    <LindaApp
      key={`${publicSession.provider}:${publicSession.repo.fullName}`}
      initialSession={publicSession}
    />
  );
}
