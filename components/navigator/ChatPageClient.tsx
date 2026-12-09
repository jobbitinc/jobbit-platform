"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { quizQuestions, type QuizOption } from "@/lib/quiz-data";
import { useCareer } from "./CareerContext";

type Message = { id: number; from: "bot" | "user"; text: string };

/** Friendly lead-ins so each quiz question reads like a conversation, not a form. */
const leadIns: Record<string, (name: string) => string> = {
  workStyle: (n) => `Nice to meet you, ${n}! Let's start simple.`,
  environment: () => "Got it. Now picture where you'd actually be.",
  strength: () => "That helps a lot. Let's talk about you for a sec.",
  workCategory: () => "Love that. Next one:",
  urgency: () => "Almost there! A practical one now.",
  physical: () => "Last question, I promise.",
};

const reactions = ["Great choice 👍", "Makes sense!", "Good to know.", "Nice, that tells me a lot.", "Awesome."];

const TYPING_MS = 750;

export function ChatPageClient() {
  const { completeQuiz, isMatching } = useCareer();
  const [messages, setMessages] = useState<Message[]>([]);
  const [typing, setTyping] = useState(false);
  const [name, setName] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [step, setStep] = useState(-1); // -1 = asking name, 0..n-1 = questions, n = done
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const nextId = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const total = quizQuestions.length;
  const question = step >= 0 && step < total ? quizQuestions[step] : null;

  const push = useCallback((from: Message["from"], text: string) => {
    setMessages((prev) => [...prev, { id: nextId.current++, from, text }]);
  }, []);

  /** Show a typing indicator, then post bot lines one after another. */
  const botSay = useCallback(
    (lines: string[], after?: () => void) => {
      setTyping(true);
      lines.forEach((line, i) => {
        timers.current.push(
          setTimeout(() => {
            push("bot", line);
            if (i === lines.length - 1) {
              setTyping(false);
              after?.();
            }
          }, TYPING_MS * (i + 1)),
        );
      });
    },
    [push],
  );

  const start = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setMessages([]);
    setAnswers({});
    setName("");
    setNameDraft("");
    setStep(-1);
    botSay(["Hey there 👋 I'm Jobbit, your career guide.", "I'll ask you a few quick questions to help you discover paths that fit you. What should I call you?"]);
  }, [botSay]);

  useEffect(() => {
    const kickoff = setTimeout(start, 0);
    return () => {
      clearTimeout(kickoff);
      timers.current.forEach(clearTimeout);
    };
  }, [start]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, typing, step]);

  const askQuestion = useCallback(
    (index: number, who: string, prefix?: string) => {
      const q = quizQuestions[index];
      const lead = leadIns[q.id]?.(who);
      const lines = [prefix, lead, q.question].filter(Boolean) as string[];
      botSay(lines, () => setStep(index));
    },
    [botSay],
  );

  const submitName = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const clean = nameDraft.trim().slice(0, 40);
      if (!clean || typing) return;
      setName(clean);
      push("user", clean);
      setStep(-2); // hide input while the bot types
      askQuestion(0, clean);
    },
    [askQuestion, nameDraft, push, typing],
  );

  const choose = useCallback(
    (opt: QuizOption) => {
      if (!question || typing) return;
      const index = step;
      setAnswers((prev) => ({ ...prev, [question.id]: opt.value }));
      push("user", `${opt.icon} ${opt.label}`);
      setStep(-2);
      const reaction = reactions[index % reactions.length];
      if (index + 1 < total) {
        askQuestion(index + 1, name, reaction);
      } else {
        botSay(
          [
            `Thanks, ${name}! I've got a good picture of you now.`,
            "Want to see the career paths that fit you best?",
          ],
          () => setStep(total),
        );
      }
    },
    [askQuestion, botSay, name, push, question, step, total, typing],
  );

  const answeredCount = Object.keys(answers).length;

  return (
    <div className="nav-page-chat nv-animate-in">
      <div className="chat-intro">
        <div className="hero-tag">Career Chat</div>
        <h1>Let&apos;s find your path, together.</h1>
        <p>Just a quick conversation. No wrong answers.</p>
      </div>

      <div className="chat-phone" role="region" aria-label="Career chat">
        <div className="chat-notch" aria-hidden />
        <div className="chat-header">
          <span className="chat-avatar">
            <Image src="/logo.png" alt="" width={120} height={42} className="chat-avatar-img" />
          </span>
          <div className="chat-header-text">
            <strong>Jobbit Guide</strong>
            <span>
              <i className="chat-online" aria-hidden /> online
            </span>
          </div>
          <button type="button" className="chat-restart" onClick={start} aria-label="Start over">
            ↺
          </button>
        </div>
        <div className="chat-progress" aria-label={`${answeredCount} of ${total} answered`}>
          <span style={{ width: `${(answeredCount / total) * 100}%` }} />
        </div>

        <div className="chat-body" ref={scrollRef} aria-live="polite">
          {messages.map((m) => (
            <div key={m.id} className={`chat-bubble chat-${m.from}`}>
              {m.text}
            </div>
          ))}
          {typing ? (
            <div className="chat-bubble chat-bot chat-typing" aria-label="Jobbit is typing">
              <span />
              <span />
              <span />
            </div>
          ) : null}

          {question && !typing ? (
            <div className="chat-options">
              {question.options.map((opt) => (
                <button key={opt.value} type="button" className="chat-option" onClick={() => choose(opt)}>
                  <span className="chat-option-icon">{opt.icon}</span>
                  <span className="chat-option-text">
                    <strong>{opt.label}</strong>
                    <small>{opt.desc}</small>
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {step === total && !typing ? (
            <div className="chat-options">
              <button
                type="button"
                className="btn-primary chat-final"
                disabled={isMatching}
                onClick={() => void completeQuiz(answers)}
              >
                {isMatching ? "Finding your paths…" : "Show my career paths →"}
              </button>
            </div>
          ) : null}
        </div>

        {step === -1 && !typing ? (
          <form className="chat-input" onSubmit={submitName}>
            <input
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Type your first name…"
              aria-label="Your first name"
              maxLength={40}
              autoFocus
            />
            <button type="submit" disabled={!nameDraft.trim()} aria-label="Send">
              ➤
            </button>
          </form>
        ) : (
          <div className="chat-input chat-input-hint">Tap an answer above</div>
        )}
      </div>
    </div>
  );
}
