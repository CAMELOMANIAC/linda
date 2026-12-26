import { LindaApp } from "@/components/calendar/LindaApp";
import { OnboardingScreen } from "@/components/onboarding/OnboardingScreen";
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
      <OnboardingScreen
        oauthConfigured={publicSession.oauthConfigured}
        initialError={initialError}
      />
    );
  }

  return <LindaApp initialSession={publicSession} />;
}
