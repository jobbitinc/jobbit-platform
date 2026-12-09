"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import type { MatchResultSet, QuizAnswers } from "@/lib/career/types";
import {
  clearPendingCareer,
  clearPendingCareerForEmail,
  readPendingCareerForEmail,
  readPendingCareer,
  writePendingCareerForEmail,
  writePendingCareer,
} from "@/lib/career-storage";
import { generateFallbackResults } from "@/lib/match-fallback";
import { toPromptAnswers, validateMatchResultSet, validateQuizAnswers } from "@/lib/career/validation";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { canSendAuthEmail, formatAuthError, markAuthEmailSent } from "@/lib/auth-email-guard";
import { APP_HOME_PATH, getAuthEmailRedirectOrigin } from "@/lib/site";

export type SessionUser = { id: string; email: string; name: string };
type ToastTone = "info" | "success" | "error";

type PersistedNavigatorState = {
  answers: QuizAnswers;
  matches: MatchResultSet;
  completedSteps: Record<string, boolean>;
};

type CareerContextValue = {
  user: SessionUser | null;
  answers: QuizAnswers;
  matches: MatchResultSet | null;
  completedSteps: Record<string, boolean>;
  bootstrapped: boolean;
  activeTradeTab: number;
  setActiveTradeTab: (n: number) => void;
  isMatching: boolean;
  authOpen: boolean;
  authLoading: boolean;
  authMode: "signup" | "login";
  openAuth: (mode?: "signup" | "login", redirectAfter?: string | null) => void;
  closeAuth: () => void;
  setAuthMode: (m: "signup" | "login") => void;
  toast: { message: string; tone: ToastTone } | null;
  showToast: (msg: string, tone?: ToastTone) => void;
  completeQuiz: (answers: QuizAnswers) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  requestLoginLink: (email: string) => Promise<void>;
  signup: (email: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
  toggleStep: (key: string) => void;
  hydrateFromStorage: () => void;
};

const CareerContext = createContext<CareerContextValue | null>(null);

export function CareerProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [answers, setAnswers] = useState<QuizAnswers>({});
  const [matches, setMatches] = useState<MatchResultSet | null>(null);
  const [completedSteps, setCompletedSteps] = useState<Record<string, boolean>>({});
  const [bootstrapped, setBootstrapped] = useState(false);
  const [activeTradeTab, setActiveTradeTab] = useState(0);
  const [isMatching, setIsMatching] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authMode, setAuthMode] = useState<"signup" | "login">("signup");
  const authInFlightRef = useRef(false);
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const authRedirectRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const readServerState = useCallback(async (): Promise<PersistedNavigatorState | null> => {
    const supabase = getSupabaseBrowserClient();
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) return null;
    const response = await fetch("/api/navigator/state", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await response.json()) as {
      ok?: boolean;
      message?: string;
      data?: unknown;
    };
    if (!response.ok || !body.ok) {
      throw new Error(body.message ?? "Failed to read navigator state.");
    }
    if (!body.data) return null;
    const payload = body.data as PersistedNavigatorState;
    const promptAnswers = toPromptAnswers(payload.answers);
    const matches = validateMatchResultSet(payload.matches, promptAnswers);
    return {
      answers: payload.answers,
      matches,
      completedSteps: payload.completedSteps ?? {},
    };
  }, []);

  const writeServerState = useCallback(async (payload: PersistedNavigatorState) => {
    const supabase = getSupabaseBrowserClient();
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (!token) throw new Error("No active auth session.");
    const response = await fetch("/api/navigator/state", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const body = (await response.json()) as { ok?: boolean; message?: string };
    if (!response.ok || !body.ok) {
      throw new Error(body.message ?? "Failed to save navigator state.");
    }
  }, []);

  const showToast = useCallback((msg: string, tone: ToastTone = "info") => {
    setToast({ message: msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const hydrateFromStorage = useCallback(() => {
    const pending = readPendingCareer();
    if (pending) {
      setAnswers(pending.answers);
      setMatches(pending.matches);
      setCompletedSteps(pending.completedSteps ?? {});
    }
  }, []);

  const hydrateSession = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      setUser(null);
      hydrateFromStorage();
      return;
    }
    const nextUser = {
      id: data.user.id,
      email: data.user.email ?? "",
      name: ((data.user.user_metadata?.name as string | undefined) ?? "Friend").trim() || "Friend",
    };
    setUser(nextUser);
    const state = await readServerState();
    if (state) {
      setAnswers(state.answers);
      setMatches(state.matches);
      setCompletedSteps(state.completedSteps);
    } else {
      const pending = readPendingCareer();
      const pendingByEmail = nextUser.email ? readPendingCareerForEmail(nextUser.email) : null;
      const resume = pendingByEmail ?? pending;
      if (resume) {
        setAnswers(resume.answers);
        setMatches(resume.matches);
        setCompletedSteps(resume.completedSteps ?? {});
        await writeServerState({
          answers: resume.answers,
          matches: resume.matches,
          completedSteps: resume.completedSteps ?? {},
        });
        clearPendingCareer();
        if (nextUser.email) clearPendingCareerForEmail(nextUser.email);
      }
    }
  }, [hydrateFromStorage, readServerState, writeServerState]);

  useEffect(() => {
    const run = async () => {
      try {
        await hydrateSession();
      } catch {
        showToast("Could not load your saved navigator data.", "error");
      } finally {
        setBootstrapped(true);
      }
    };
    void run();

    const supabase = getSupabaseBrowserClient();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
        void hydrateSession();
      }
      if (event === "SIGNED_OUT") {
        setUser(null);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [hydrateSession, showToast]);

  const persistBundle = useCallback(
    async (next: PersistedNavigatorState) => {
      if (!user) {
        writePendingCareer(next);
        return;
      }
      await writeServerState(next);
    },
    [user, writeServerState],
  );

  const completeQuiz = useCallback(
    async (rawAnswers: QuizAnswers) => {
      setIsMatching(true);
      try {
        const quizAnswers = validateQuizAnswers(rawAnswers);
        setAnswers(quizAnswers);
        const promptAnswers = toPromptAnswers(quizAnswers);

        let result: MatchResultSet | null = null;
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 38000);
          const response = await fetch("/api/match", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ quizAnswers }),
            signal: controller.signal,
          });
          clearTimeout(timeoutId);
          const body = (await response.json()) as {
            ok?: boolean;
            message?: string;
            data?: unknown;
          };
          if (response.ok && body.ok && body.data) {
            result = validateMatchResultSet(body.data, promptAnswers);
          }
        } catch {
          result = null;
        }

        if (!result) {
          result = validateMatchResultSet(generateFallbackResults(quizAnswers), promptAnswers);
          showToast("Showing backup matches while our AI is busy. You can retake the quiz anytime.", "info");
        }

        setMatches(result);
        setCompletedSteps({});
        setActiveTradeTab(0);
        await persistBundle({
          answers: quizAnswers,
          matches: result,
          completedSteps: {},
        });
        router.push("/navigator/results");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not generate matches right now.";
        showToast(message, "error");
      } finally {
        setIsMatching(false);
      }
    },
    [persistBundle, router, showToast],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      if (authInFlightRef.current) return;
      authInFlightRef.current = true;
      setAuthLoading(true);
      try {
      const supabase = getSupabaseBrowserClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error || !data.user) {
        showToast(formatAuthError(error?.message ?? "Invalid email or password."), "error");
        return;
      }
      const pendingByEmail = data.user.email ? readPendingCareerForEmail(data.user.email) : null;
      const pendingSession = readPendingCareer();
      const pending = pendingByEmail ?? pendingSession;
      setUser({
        id: data.user.id,
        email: data.user.email ?? email.trim(),
        name: ((data.user.user_metadata?.name as string | undefined) ?? "Friend").trim() || "Friend",
      });
      const state = await readServerState();
      if (state) {
        setAnswers(state.answers);
        setMatches(state.matches);
        setCompletedSteps(state.completedSteps);
      } else if (pending) {
        setAnswers(pending.answers);
        setMatches(pending.matches);
        setCompletedSteps(pending.completedSteps ?? {});
        await writeServerState({
          answers: pending.answers,
          matches: pending.matches,
          completedSteps: pending.completedSteps ?? {},
        });
        clearPendingCareer();
        if (data.user.email) clearPendingCareerForEmail(data.user.email);
      }
      setAuthOpen(false);
      showToast(
        `Welcome back, ${((data.user.user_metadata?.name as string | undefined) ?? "Friend").trim() || "Friend"}!`,
        "success",
      );
      const dest = authRedirectRef.current;
      authRedirectRef.current = null;
      router.push(dest && dest.startsWith("/") ? dest : "/navigator/dashboard");
      } finally {
        authInFlightRef.current = false;
        setAuthLoading(false);
      }
    },
    [readServerState, router, showToast, writeServerState],
  );

  const requestLoginLink = useCallback(
    async (email: string) => {
      const trimmed = email.trim();
      if (authInFlightRef.current) return;
      const cooldown = canSendAuthEmail(trimmed);
      if (!cooldown.ok) {
        showToast(`Please wait ${cooldown.retryInSec}s before requesting another email.`, "error");
        return;
      }
      authInFlightRef.current = true;
      setAuthLoading(true);
      try {
      const supabase = getSupabaseBrowserClient();
      const appUrl = getAuthEmailRedirectOrigin();
      const dest = authRedirectRef.current;
      const next = dest && dest.startsWith("/") ? dest : "/navigator/dashboard";
      const { error } = await supabase.auth.signInWithOtp({
        email: trimmed,
        options: {
          shouldCreateUser: false,
          emailRedirectTo: `${appUrl}/navigator/login?next=${encodeURIComponent(next)}`,
        },
      });
      if (error) {
        showToast(formatAuthError(error.message), "error");
        return;
      }
      markAuthEmailSent(trimmed);
      setAuthOpen(false);
      showToast("Check your email for a sign-in link.", "success");
      } finally {
        authInFlightRef.current = false;
        setAuthLoading(false);
      }
    },
    [showToast],
  );

  const signup = useCallback(
    async (email: string, name: string) => {
      const trimmed = email.trim();
      if (authInFlightRef.current) return;
      const cooldown = canSendAuthEmail(trimmed);
      if (!cooldown.ok) {
        showToast(`Please wait ${cooldown.retryInSec}s before requesting another email.`, "error");
        return;
      }
      authInFlightRef.current = true;
      setAuthLoading(true);
      try {
      let m = matches;
      let a = answers;
      let c = completedSteps;
      if (!m) {
        const pending = readPendingCareer();
        if (pending) {
          m = pending.matches;
          a = pending.answers;
          c = pending.completedSteps ?? {};
          setMatches(m);
          setAnswers(a);
          setCompletedSteps(c);
        }
      }
      if (!m) {
        showToast("No quiz results to save. Take the quiz first.", "error");
        return;
      }
      const supabase = getSupabaseBrowserClient();
      const appUrl = getAuthEmailRedirectOrigin();
      const dest = authRedirectRef.current;
      const next = dest && dest.startsWith("/") ? dest : "/navigator/dashboard";
      const { error } = await supabase.auth.signInWithOtp({
        email: trimmed,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: `${appUrl}/navigator/login?next=${encodeURIComponent(next)}`,
          data: { name: name.trim() },
        },
      });
      if (error) {
        showToast(formatAuthError(error.message), "error");
        return;
      }
      markAuthEmailSent(trimmed);
      writePendingCareerForEmail(trimmed, {
        answers: a,
        matches: m,
        completedSteps: c,
      });
      setAuthOpen(false);
      showToast("Check your email to unlock your full roadmap.", "success");
      } finally {
        authInFlightRef.current = false;
        setAuthLoading(false);
      }
    },
    [answers, completedSteps, matches, showToast],
  );

  const logout = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    await supabase.auth.signOut();
    setUser(null);
    setAnswers({});
    setMatches(null);
    setCompletedSteps({});
    showToast("Signed out successfully", "success");
    router.push(APP_HOME_PATH);
  }, [router, showToast]);

  const toggleStep = useCallback(
    (key: string) => {
      setCompletedSteps((prev) => {
        const next = { ...prev, [key]: !prev[key] };
        if (matches) {
          void persistBundle({ answers, matches, completedSteps: next }).catch(() => {
            setCompletedSteps(prev);
            showToast("Could not save progress. Try again.", "error");
          });
        }
        return next;
      });
    },
    [answers, matches, persistBundle, showToast],
  );

  const openAuth = useCallback((mode: "signup" | "login" = "signup", redirectAfter?: string | null) => {
    setAuthMode(mode);
    const safe =
      redirectAfter && redirectAfter.trim().length > 0 && redirectAfter.startsWith("/") ? redirectAfter : null;
    authRedirectRef.current = safe;
    setAuthOpen(true);
  }, []);

  const closeAuth = useCallback(() => {
    authRedirectRef.current = null;
    setAuthOpen(false);
  }, []);

  const value = useMemo<CareerContextValue>(
    () => ({
      user,
      answers,
      matches,
      completedSteps,
      bootstrapped,
      activeTradeTab,
      setActiveTradeTab,
      isMatching,
      authOpen,
      authLoading,
      authMode,
      openAuth,
      closeAuth,
      setAuthMode,
      toast,
      showToast,
      completeQuiz,
      login,
      requestLoginLink,
      signup,
      logout,
      toggleStep,
      hydrateFromStorage,
    }),
    [
      user,
      answers,
      matches,
      completedSteps,
      bootstrapped,
      activeTradeTab,
      isMatching,
      authOpen,
      authLoading,
      authMode,
      openAuth,
      closeAuth,
      setAuthMode,
      toast,
      showToast,
      completeQuiz,
      login,
      requestLoginLink,
      signup,
      logout,
      toggleStep,
      hydrateFromStorage,
    ],
  );

  return <CareerContext.Provider value={value}>{children}</CareerContext.Provider>;
}

export function useCareer() {
  const ctx = useContext(CareerContext);
  if (!ctx) throw new Error("useCareer must be used within CareerProvider");
  return ctx;
}
