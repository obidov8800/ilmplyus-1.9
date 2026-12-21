import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { API } from '@/api/api';
import useAuthStore from '@/store/useAuthStore';
import { notifyError } from '@/utils/notify';
import type {
  ExamAttemptData,
  StartAttemptResponse,
  ExamAnswerPayload,
  ExamSubmitResult,
  StoredAnswer,
} from '@/types/exam.types';
import './studentExam.css';

type PageView = 'loading' | 'error' | 'exam' | 'result';

const DIFFICULTY_LABEL: Record<string, string> = {
  easy: 'Oson',
  medium: 'O‘rtacha',
  hard: 'Qiyin',
};

/** Matnli javob yozilayotganda shuncha kutib yuboriladi (har harfga so'rov ketmasin). */
const TEXT_SAVE_DELAY_MS = 800;
/** Vaqt tugaganda avtomatik topshirish xato bersa — qayta urinish oralig'i va soni. */
const AUTO_SUBMIT_RETRY_MS = 5000;
const AUTO_SUBMIT_MAX_TRIES = 5;

/**
 * Javoblar shu brauzerda ham saqlanadi: ilgari F5 dan keyin belgilangan javoblar bo'sh ko'rinardi (server faqat
 * sonini qaytaradi). Cheklov (B-5): boshqa qurilmada oldingi javoblar ko'rinmaydi (1.9, audit 3.14).
 */
const answersStorageKey = (attemptId: number) => `exam-answers:${attemptId}`;

function loadStoredAnswers(attemptId: number): Map<number, StoredAnswer> {
  try {
    const raw = localStorage.getItem(answersStorageKey(attemptId));
    const entries: unknown = raw ? JSON.parse(raw) : [];
    return new Map(Array.isArray(entries) ? (entries as [number, StoredAnswer][]) : []);
  } catch {
    return new Map();
  }
}

function forgetStoredAnswers(attemptId: number | null) {
  if (!attemptId) return;
  try {
    localStorage.removeItem(answersStorageKey(attemptId));
  } catch {
    // localStorage yopiq — saqlanmagan ham
  }
}

const StudentExamPage = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);

  const [view, setView] = useState<PageView>('loading');
  const [attemptId, setAttemptId] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Map<number, StoredAnswer>>(new Map());
  const [submitResult, setSubmitResult] = useState<ExamSubmitResult | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoSubmittedRef = useRef(false);
  const hasStartedRef = useRef(false);
  // Imtihon tugash vaqti (ms). Ilgari taymer har soniyada 1 ayirardi: fon tabda yoki qurilma uxlaganda sekinlashib,
  // serverdagi vaqtdan orqada qolardi. Endi qolgan vaqt shu aniq vaqtdan hisoblanadi (1.9, audit 3.14).
  const deadlineRef = useRef<number | null>(null);
  const pendingTextRef = useRef<Map<number, string>>(new Map());
  const textTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSubmitTriesRef = useRef(0);
  const submittedRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startMutation = useMutation({
    mutationFn: (payload: { student_id: number }) =>
      API.post<StartAttemptResponse>(`/exam-sessions/${sessionId}/start`, payload).then(
        (r) => r.data,
      ),
    onSuccess: (data) => {
      setAttemptId(data.attempt_id);
      deadlineRef.current = Date.now() + Number(data.remaining_seconds) * 1000;
      setRemainingSeconds(data.remaining_seconds);
      setAnswers(loadStoredAnswers(data.attempt_id));
    },
    onError: () => {
      setErrorMsg('Testni boshlashda xatolik yuz berdi.');
      setView('error');
    },
  });

  const { data: attemptData, isLoading: attemptLoading } = useQuery<ExamAttemptData>({
    queryKey: ['exam-attempt', attemptId],
    queryFn: () => API.get<ExamAttemptData>(`/exam-attempts/${attemptId}`).then((r) => r.data),
    enabled: !!attemptId,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // Imtihon davomida savollar o'zgarmasligi kerak: boshqa yozuvlardan keyingi avtomatik yangilash (utils/dataSync.ts)
    // bu so'rovga tegmaydi.
    meta: { noAutoSync: true },
  });

  const answerMutation = useMutation({
    mutationFn: (payload: ExamAnswerPayload) =>
      API.post(`/exam-attempts/${attemptId}/answer`, payload),
  });

  /**
   * Yozilayotgan matnli javoblarni darhol yuboradi (kutish taymeri bekor qilinadi). Ilgari matn faqat maydondan
   * chiqqanda yuborilardi: vaqt tugab avtomatik topshirilganda oxirgi yozilgan javob yo'qolardi. Endi yozish to'xtagach,
   * maydondan chiqqanda va har topshirishdan OLDIN yuboriladi (1.9, audit 3.14).
   */
  const flushTextAnswers = useCallback(async () => {
    if (textTimerRef.current !== null) {
      clearTimeout(textTimerRef.current);
      textTimerRef.current = null;
    }
    const pending = [...pendingTextRef.current.entries()].filter(([, text]) => text.trim());
    pendingTextRef.current.clear();
    if (!attemptId) return;
    await Promise.all(
      pending.map(([questionId, text]) =>
        API.post(`/exam-attempts/${attemptId}/answer`, {
          question_id: questionId,
          text_answer: text,
        }).catch(() => undefined),
      ),
    );
  }, [attemptId]);

  const submitMutation = useMutation({
    mutationFn: async () => {
      await flushTextAnswers();
      return API.post<ExamSubmitResult>(`/exam-attempts/${attemptId}/submit`).then((r) => r.data);
    },
    onSuccess: (data) => {
      submittedRef.current = true;
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
      clearTimer();
      forgetStoredAnswers(attemptId);
      setSubmitResult(data);
      setView('result');
    },
  });

  const submitMutationRef = useRef(submitMutation);
  useEffect(() => {
    submitMutationRef.current = submitMutation;
  }, [submitMutation]);

  // Vaqt tugaganda avtomatik topshirish. Ilgari xato bersa (internet uzilishi) qayta urinilmasdi — natija serverga
  // bormay qolardi. Endi bir necha marta qayta urinadi, bo'lmasa o'quvchiga «Yakunlash» ni bosishni aytadi
  // (1.9, audit 3.14).
  const handleAutoSubmit = useCallback(() => {
    if (autoSubmittedRef.current) return;
    autoSubmittedRef.current = true;
    const trySubmit = () => {
      if (submittedRef.current) return;
      autoSubmitTriesRef.current += 1;
      submitMutationRef.current.mutate(undefined, {
        onError: () => {
          if (submittedRef.current) return;
          if (autoSubmitTriesRef.current < AUTO_SUBMIT_MAX_TRIES) {
            retryTimerRef.current = setTimeout(trySubmit, AUTO_SUBMIT_RETRY_MS);
          } else {
            notifyError(
              t(
                'studentExam.autoSubmitFailed',
                'Vaqt tugadi, lekin javoblar yuborilmadi. Internetni tekshirib, «Yakunlash» tugmasini bosing.',
              ),
            );
          }
        },
      });
    };
    trySubmit();
  }, [t]);

  // Sahifadan chiqilganda kutayotgan taymerlar to'xtatiladi.
  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
      if (textTimerRef.current !== null) clearTimeout(textTimerRef.current);
    },
    [],
  );

  // Javoblar shu brauzerda ham saqlanib boradi (F5 dan keyin qaytadi).
  useEffect(() => {
    if (!attemptId || submittedRef.current) return;
    try {
      localStorage.setItem(answersStorageKey(attemptId), JSON.stringify([...answers.entries()]));
    } catch {
      // xotira to'lgan yoki yopiq — javoblar baribir serverga yuborilgan
    }
  }, [answers, attemptId]);

  useEffect(() => {
    if (hasStartedRef.current) return;
    if (!user?.id || !sessionId) {
      return;
    }
    hasStartedRef.current = true;
    startMutation.mutate({ student_id: user.id });
  }, [setErrorMsg, setView, startMutation, user, sessionId]);

  const isAttemptDone =
    !!attemptData &&
    (attemptData.attempt.status === 'submitted' || attemptData.attempt.status === 'timed_out');

  const resolvedView: PageView =
    view === 'result' || view === 'error'
      ? view
      : isAttemptDone
        ? 'error'
        : !attemptLoading && !!attemptData
          ? 'exam'
          : 'loading';

  const displayErrorMsg = isAttemptDone ? 'Bu test allaqachon yakunlangan.' : errorMsg;

  useEffect(() => {
    if (resolvedView !== 'exam') return;
    clearTimer();
    timerRef.current = setInterval(() => {
      const deadline = deadlineRef.current;
      if (deadline === null) return;
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemainingSeconds(left);
      if (left <= 0) {
        clearTimer();
        handleAutoSubmit();
      }
    }, 1000);
    return clearTimer;
  }, [resolvedView, clearTimer, handleAutoSubmit]);

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60)
      .toString()
      .padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const isAnswered = (questionId: number) => {
    const a = answers.get(questionId);
    if (!a) return false;
    if (a.selected_option_id !== undefined) return true;
    if (a.selected_option_ids && a.selected_option_ids.length > 0) return true;
    if (a.text_answer !== undefined && a.text_answer.trim() !== '') return true;
    return false;
  };

  const handleOptionSelect = (questionId: number, optionId: number, type: string) => {
    if (type === 'multiple_choice') {
      setAnswers((prev) => {
        const newMap = new Map(prev);
        const existing = prev.get(questionId)?.selected_option_ids ?? [];
        const updated = existing.includes(optionId)
          ? existing.filter((id) => id !== optionId)
          : [...existing, optionId];
        newMap.set(questionId, { selected_option_ids: updated });
        answerMutation.mutate({
          question_id: questionId,
          selected_option_ids: updated,
        });
        return newMap;
      });
    } else {
      setAnswers((prev) => {
        const newMap = new Map(prev);
        newMap.set(questionId, { selected_option_id: optionId });
        return newMap;
      });
      answerMutation.mutate({
        question_id: questionId,
        selected_option_id: optionId,
      });
    }
  };

  const handleTextChange = (questionId: number, text: string) => {
    setAnswers((prev) => {
      const newMap = new Map(prev);
      newMap.set(questionId, { text_answer: text });
      return newMap;
    });
    // Yozish to'xtagach yuboriladi (pastda: maydondan chiqqanda va topshirishdan oldin ham).
    pendingTextRef.current.set(questionId, text);
    if (textTimerRef.current !== null) clearTimeout(textTimerRef.current);
    textTimerRef.current = setTimeout(() => {
      void flushTextAnswers();
    }, TEXT_SAVE_DELAY_MS);
  };

  const handleTextBlur = () => {
    void flushTextAnswers();
  };

  const handleSubmitConfirm = () => {
    setShowConfirm(false);
    submitMutation.mutate();
  };

  if (resolvedView === 'loading') {
    return (
      <div className="exam-page container">
        <div className="exam-loading">
          <div className="exam-spinner" />
          <span>Yuklanmoqda...</span>
        </div>
      </div>
    );
  }

  if (resolvedView === 'error') {
    return (
      <div className="exam-page container">
        <div className="exam-error-card">
          <p>{displayErrorMsg}</p>
        </div>
      </div>
    );
  }

  if (resolvedView === 'result' && submitResult) {
    return (
      <div className="exam-page container">
        <div className="exam-result-card">
          <h2 className="exam-result-title">
            {submitResult.is_passed ? 'Tabriklaymiz!' : 'Afsuski...'}
          </h2>
          <div className={`exam-result-badge ${submitResult.is_passed ? 'passed' : 'failed'}`}>
            {submitResult.status_text}
          </div>
          <div className="exam-result-stats">
            <div className="exam-result-stat">
              <span className="exam-result-label">Natija</span>
              <span className="exam-result-value">
                {Number(submitResult.percentage).toFixed(1)}%
              </span>
            </div>
            <div className="exam-result-stat">
              <span className="exam-result-label">To'g'ri javoblar</span>
              <span className="exam-result-value">
                {submitResult.correct_count}/{submitResult.total_questions}
              </span>
            </div>
            <div className="exam-result-stat">
              <span className="exam-result-label">O'tish chegarasi</span>
              <span className="exam-result-value">{submitResult.pass_percentage}%</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const questions = attemptData!.questions;
  const currentQuestion = questions[currentIndex];
  const currentAnswer = answers.get(currentQuestion.question_id);
  const unansweredCount = questions.filter((q) => !isAnswered(q.question_id)).length;

  return (
    <div className="exam-page container">
      <div className="exam-header">
        <div className="exam-header-left">
          <span className="exam-student-name">{attemptData!.attempt.student_name}</span>
          <span className="exam-header-info">
            TEST: {attemptData!.attempt.course}&nbsp;&nbsp;&nbsp;Guruh:{' '}
            {attemptData!.attempt.group_name}
          </span>
        </div>
        <div className={`exam-timer${remainingSeconds <= 60 ? ' exam-timer-warning' : ''}`}>
          {formatTime(remainingSeconds)}
        </div>
      </div>

      <div className="exam-body">
        <div className="exam-nav-panel">
          <div className="exam-nav-header">Savollar</div>
          <div className="exam-nav-grid">
            {questions.map((q, idx) => (
              <button
                key={q.question_id}
                className={[
                  'exam-nav-btn',
                  isAnswered(q.question_id) ? 'answered' : '',
                  idx === currentIndex ? 'current' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => setCurrentIndex(idx)}
              >
                {q.order}
              </button>
            ))}
          </div>
          <div className="exam-yakunlash-wrap">
            <button
              className="exam-yakunlash-btn"
              onClick={() => setShowConfirm(true)}
              disabled={submitMutation.isPending}
            >
              Yakunlash
            </button>
          </div>
        </div>

        <div className="exam-question-area">
          <div className="exam-question-meta">
            {currentQuestion.order} - Savol
            {currentQuestion.difficulty_level
              ? ` | ${
                  DIFFICULTY_LABEL[currentQuestion.difficulty_level] ??
                  currentQuestion.difficulty_level
                }`
              : ''}
          </div>

          <div className="exam-question-content">
            <p className="exam-question-text">{currentQuestion.question_text}</p>

            <div className="exam-options">
              {currentQuestion.question_type === 'text_answer' ? (
                <input
                  className="exam-text-input"
                  type="text"
                  placeholder="Javobingizni yozing..."
                  value={currentAnswer?.text_answer ?? ''}
                  onChange={(e) => handleTextChange(currentQuestion.question_id, e.target.value)}
                  onBlur={handleTextBlur}
                />
              ) : (
                currentQuestion.options.map((opt) => {
                  const selected =
                    currentQuestion.question_type === 'multiple_choice'
                      ? (currentAnswer?.selected_option_ids?.includes(opt.id) ?? false)
                      : currentAnswer?.selected_option_id === opt.id;
                  return (
                    <button
                      key={opt.id}
                      className={`exam-option-btn${selected ? ' selected' : ''}`}
                      onClick={() =>
                        handleOptionSelect(
                          currentQuestion.question_id,
                          opt.id,
                          currentQuestion.question_type,
                        )
                      }
                    >
                      {opt.option_text}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="exam-question-footer">
            <button
              className="exam-btn-secondary"
              disabled={currentIndex === 0}
              onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
            >
              Orqaga
            </button>
            <button
              className="exam-btn-primary"
              disabled={currentIndex === questions.length - 1}
              onClick={() => setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))}
            >
              Keyingi
            </button>
          </div>
        </div>
      </div>

      {showConfirm && (
        <div className="exam-modal-overlay" onClick={() => setShowConfirm(false)}>
          <div className="exam-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="exam-modal-title">Testni yakunlashni xohlaysizmi?</h3>
            <p className="exam-modal-text">
              Javob berilmagan savollar: <strong>{unansweredCount}</strong> ta
            </p>
            <div className="exam-modal-actions">
              <button className="exam-btn-secondary" onClick={() => setShowConfirm(false)}>
                Bekor qilish
              </button>
              <button
                className="exam-btn-primary"
                onClick={handleSubmitConfirm}
                disabled={submitMutation.isPending}
              >
                {submitMutation.isPending ? 'Yuborilmoqda...' : 'Ha, yakunlash'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default StudentExamPage;
