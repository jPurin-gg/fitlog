"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */
import React from "react";
import Link from "next/link";
import { 
  Activity, 
  Flame, 
  Dumbbell, 
  Plus,
  Calendar,
  Settings,
  Sparkles,
  Loader2,
  X,
  Target,
  RefreshCw,
  ChevronRight,
  Clock,
  HeartPulse,
  Scale,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { AlternativeCoachModal } from "@/features/exercises/components/AlternativeCoachModal";
import { LogoutButton, useAuth } from "@/components/AuthGate";
import { AIToggle, useAISettings } from "@/components/AISettings";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import { ApiError, apiErrorMessage, apiFetch, apiTimeouts } from "@/lib/api";
import { displayPlanText, formatPlanMonth } from "@/lib/fitlog";
import type { TodayPlanSession } from "@/features/today/api";
import { formatDateKey } from "@/features/today/date";
import { useToday } from "@/features/today/useToday";
import type { WorkoutPlanExercise } from "@/features/workout/types";
import { useMonthlyPromptDismissal } from "./useMonthlyPromptDismissal";
import BodyMeasurements from "./BodyMeasurements";

const STAT_ICONS: Record<string, React.ReactNode> = {
  "消費カロリー": <Flame className="w-5 h-5" />,
  "活動時間": <Clock className="w-5 h-5" />,
  "体重": <Scale className="w-5 h-5" />,
  "心拍数": <HeartPulse className="w-5 h-5" />,
};

const WEEKDAY_OPTIONS = [
  { value: 0, label: "日" },
  { value: 1, label: "月" },
  { value: 2, label: "火" },
  { value: 3, label: "水" },
  { value: 4, label: "木" },
  { value: 5, label: "金" },
  { value: 6, label: "土" },
];

const EQUIPMENT_OPTIONS = ["ダンベル", "バーベル", "マシン", "ケーブル", "自重", "チューブ・バンド", "ケトルベル", "メディシンボール", "EZバー", "その他"];
const ENVIRONMENT_OPTIONS = ["ジム", "家", "どちらも"];

function exerciseTargetText(exercise: WorkoutPlanExercise) {
  const weight = exercise.target_weight > 0 ? `${exercise.target_weight}kg × ` : "";
  return `${exercise.planned_sets}セット / ${weight}${exercise.target_reps}回`;
}

export default function DashboardPage() {
  const { user } = useAuth();
  const [showMonthlyModal, setShowMonthlyModal] = React.useState(false);
  const [showPreferencesModal, setShowPreferencesModal] = React.useState(false);
  const [preferences, setPreferences] = React.useState<any>(null);
  const [dashboardData, setDashboardData] = React.useState<any>(null);
  const [dashboardVersion, setDashboardVersion] = React.useState(0);
  const [altModalData, setAltModalData] = React.useState<{exIdx: number, exName: string, exId?: string} | null>(null);
  const { today, error: todayError, refresh: refreshToday } = useToday();
  const [menuSaving, setMenuSaving] = React.useState(false);
  const [menuError, setMenuError] = React.useState("");
  // 月間プランの案内はブラウザの年月で判定する（docs.md「月間プランの案内」）。
  const [currentMonth, setCurrentMonth] = React.useState(() => formatPlanMonth(new Date()));
  const promptScope = `${user.id}:${currentMonth}`;
  const [monthlyLoad, setMonthlyLoad] = React.useState({ scope: "", missing: false });
  const promptHandledRef = React.useRef("");
  const { ready: dismissalReady, dismissed, dismiss } = useMonthlyPromptDismissal(user.id, currentMonth);

  const closeMonthlyModal = () => {
    promptHandledRef.current = promptScope;
    setShowMonthlyModal(false);
  };

  // ホームの「種目を変更」は今日の日次予定を保存し、開始される内容と表示をそろえる。
  const replaceTodayExercise = async (index: number, replacement: string | { id?: string; name?: string }) => {
    const plan = today?.plan;
    if (!today || !plan || menuSaving) return;
    if (typeof replacement === "string" || !replacement.id) {
      setMenuError("辞書にある種目を選んでください。");
      return;
    }
    const replacementID = replacement.id;
    const replacementName = replacement.name || "";
    setMenuSaving(true);
    setMenuError("");
    try {
      await apiFetch<TodayPlanSession>(`/api/workout-plans/${today.date}`, {
        method: "PUT",
        body: JSON.stringify({
          workout_title: plan.plan.workout_title,
          target: plan.plan.target,
          estimated_duration_min: plan.plan.estimated_duration_min,
          coach_note: plan.plan.coach_note,
          exercises: plan.plan.exercises.map((exercise, i) => i === index
            ? { exercise_id: replacementID, name: replacementName, planned_sets: exercise.planned_sets, target_weight: 0, target_reps: exercise.target_reps }
            : { exercise_id: exercise.exercise_id, name: exercise.name, planned_sets: exercise.planned_sets, target_weight: exercise.target_weight, target_reps: exercise.target_reps }),
        }),
      });
      await refreshToday();
    } catch (e) {
      console.error("Failed to save today's plan:", e);
      setMenuError(apiErrorMessage(e, "今日の予定を保存できませんでした。"));
    } finally {
      setMenuSaving(false);
    }
  };

  React.useEffect(() => {
    const refreshDate = () => {
      setCurrentMonth(formatPlanMonth(new Date()));
    };
    refreshDate();
    window.addEventListener("focus", refreshDate);
    document.addEventListener("visibilitychange", refreshDate);
    const interval = window.setInterval(refreshDate, 60_000);
    return () => {
      window.removeEventListener("focus", refreshDate);
      document.removeEventListener("visibilitychange", refreshDate);
      window.clearInterval(interval);
    };
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    apiFetch<any>("/api/dashboard")
      .then(data => { if (!controller.signal.aborted) setDashboardData(data); })
      .catch(err => { if (!controller.signal.aborted) console.error(err); });

    apiFetch<any>("/api/preferences")
      .then(data => { if (!controller.signal.aborted) setPreferences(data); })
      .catch(err => { if (!controller.signal.aborted) console.error(err); });
    return () => controller.abort();
  }, [user.id, dashboardVersion]);

  React.useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 対象月の変更時は前の月の案内をクリアする。
    setShowMonthlyModal(false);
    apiFetch<any>(`/api/monthly-plans/${currentMonth}`, { signal: controller.signal })
      .then(() => {
        if (controller.signal.aborted) return;
        setMonthlyLoad({ scope: promptScope, missing: false });
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) {
          setMonthlyLoad({ scope: promptScope, missing: true });
          return;
        }
        setMonthlyLoad({ scope: promptScope, missing: false });
        console.error("Failed to fetch monthly plan:", err);
      });
    return () => controller.abort();
  }, [currentMonth, promptScope]);

  React.useEffect(() => {
    if (!dismissalReady || monthlyLoad.scope !== promptScope || !monthlyLoad.missing) return;
    if (promptHandledRef.current === promptScope) return;
    promptHandledRef.current = promptScope;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- プラン取得と保存設定の読み込み後に一度だけ案内を開く。
    if (!dismissed) setShowMonthlyModal(true);
  }, [dismissalReady, dismissed, monthlyLoad, promptScope]);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-white p-4 md:p-8 font-sans selection:bg-primary/30">
      <AnimatePresence>
        {showMonthlyModal && (
          <MonthlyPlanModal
            key={promptScope}
            month={currentMonth}
            onClose={closeMonthlyModal}
            onDismissMonth={() => { dismiss(); closeMonthlyModal(); }}
            onPlanGenerated={() => {
              setMonthlyLoad({ scope: promptScope, missing: false });
              closeMonthlyModal();
              void refreshToday();
            }}
          />
        )}
        {showPreferencesModal && (
          <TrainingPreferencesModal
            initialPreferences={preferences}
            onClose={() => setShowPreferencesModal(false)}
            onSaved={(saved: any) => {
              setPreferences(saved);
              setShowPreferencesModal(false);
            }}
          />
        )}
        {altModalData && (
          <AlternativeCoachModal 
            exerciseId={altModalData.exId}
            exerciseName={altModalData.exName}
            onClose={() => setAltModalData(null)}
            onReplace={(newExercise: string | { id?: string; name?: string }) => {
              void replaceTodayExercise(altModalData.exIdx, newExercise);
              setAltModalData(null);
            }}
          />
        )}
      </AnimatePresence>

      {/* 背景の光 */}
      <div className="fixed top-[-10%] left-[-10%] w-[40%] h-[40%] bg-primary/10 blur-[120px] rounded-full pointer-events-none" />
      <div className="fixed bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-secondary/10 blur-[120px] rounded-full pointer-events-none" />

      <main className="max-w-7xl mx-auto relative z-10">
        {/* ヘッダー */}
        <header className="flex flex-col gap-5 sm:flex-row sm:justify-between sm:items-center mb-12">
          <div className="min-w-0">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight mb-1">
              おかえりなさい
              <span className="block text-gradient">{user.nickname}さん</span>
            </h1>
            <p className="text-white/50">今日のコンディションに合わせて進めましょう。</p>
          </div>
          <div className="flex flex-wrap gap-3 sm:gap-4 w-full sm:w-auto">
            <AIToggle />
            <Link href="/calendar" className="flex-none p-3 glass rounded-2xl hover:bg-white/10 transition-colors block">
              <Calendar className="w-5 h-5 text-white/70" />
            </Link>
            <button
              onClick={() => setShowPreferencesModal(true)}
              className="flex-none p-3 glass rounded-2xl hover:bg-white/10 transition-colors"
              aria-label="トレーニング設定"
            >
              <Settings className="w-5 h-5 text-white/70" />
            </button>
            <LogoutButton />
            <Link href="/workout" className="w-full sm:w-auto px-6 py-3 bg-primary text-black font-bold rounded-2xl glow-primary hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-2 justify-center">
              <Plus className="w-5 h-5" />
              <span>記録を始める</span>
            </Link>
          </div>
        </header>

        <div className="mb-6">
          <button
            onClick={() => { promptHandledRef.current = promptScope; setShowMonthlyModal(true); }}
            className="text-sm font-bold text-primary hover:text-white transition-colors"
          >
            月間プランを作成／見直す
          </button>
        </div>

        {/* 今日のワークアウト */}
        <section className="mb-8">
          <div className="glass rounded-[32px] p-6 md:p-10 relative overflow-hidden border border-white/10 shadow-2xl shadow-primary/5">
            <div className="absolute top-0 right-0 p-8 text-primary/5 pointer-events-none">
              <Dumbbell className="w-64 h-64 -rotate-12" />
            </div>

            <div className="relative z-10">
              <div className="flex items-center gap-3 mb-8">
                <div className="w-12 h-12 rounded-2xl bg-primary/20 flex items-center justify-center text-primary">
                  <Flame className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold tracking-tight">今日のメニュー</h2>
                  <p className="text-white/50 text-sm font-medium">{today ? formatDateKey(today.date, { weekday: 'long', month: 'long', day: 'numeric' }) : ''}</p>
                </div>
              </div>

              {today?.workout && (
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm">
                  <span className="text-white/70">
                    {today.workout.status === "active" ? "今日のワークアウトは進行中です。" : "今日のワークアウトは記録済みです。"}
                  </span>
                  <Link href={`/workouts/${today.workout.id}`} className="font-bold text-primary hover:text-white transition-colors">
                    記録を見る
                  </Link>
                </div>
              )}

              {(() => {
                if (!today) {
                  return todayError ? (
                    <div className="text-center py-12">
                      <h3 className="text-lg font-bold mb-2">今日の予定を読み込めませんでした</h3>
                      <p className="text-white/50 text-sm mb-6">{apiErrorMessage(todayError, "時間をおいて再度お試しください。")}</p>
                      <Link href="/workout" className="inline-flex px-6 py-3 bg-primary text-black font-bold rounded-2xl">
                        記録を始める
                      </Link>
                    </div>
                  ) : (
                    <div className="py-12 text-center text-white/30 text-sm flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" /> 今日の予定を読み込み中...
                    </div>
                  );
                }

                if (today.rest_day) {
                  return (
                    <div className="bg-white/5 rounded-3xl p-8 text-center border border-white/10 relative overflow-hidden">
                      <div className="relative z-10">
                        <span className="text-4xl mb-4 block">☕️</span>
                        <h3 className="text-2xl font-black text-white mb-2">休息日</h3>
                        <p className="text-white/60">今日はオフの日です。しっかり休んで回復しましょう。</p>
                      </div>
                    </div>
                  );
                }

                const plan = today.plan;
                if (!plan) {
                  return (
                    <div className="text-center py-12">
                      <div className="inline-block p-4 rounded-full bg-white/5 mb-4">
                        <Target className="w-8 h-8 text-white/20" />
                      </div>
                      <h3 className="text-lg font-bold mb-2">月間プランは任意です</h3>
                      <p className="text-white/50 text-sm mb-6">種目を選べば、AIや月間プランなしですぐに記録できます。</p>
                      <Link href="/workout" className="inline-flex px-6 py-3 bg-primary text-black font-bold rounded-2xl">
                        プランなしで記録を始める
                      </Link>
                    </div>
                  );
                }

                const isDraft = plan.status === "draft";
                return (
                  <div className="bg-primary/10 rounded-3xl p-6 lg:p-8 border border-primary/20">
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-8">
                      <div>
                        <span className="text-[10px] font-black tracking-widest text-primary bg-primary/20 px-3 py-1 rounded-full mb-3 inline-block">
                          {isDraft ? "月間プランより" : "今日の予定"}
                        </span>
                        <h3 className="text-3xl md:text-4xl font-black tracking-tight text-white mb-2">{displayPlanText(plan.plan.workout_title)}</h3>
                        <p className="text-white/50 text-sm">
                          {isDraft ? "月間プランから組んだ今日のメニューです。カレンダーで調整できます。" : "保存済みの今日の予定です。"}
                          {plan.plan.target && plan.plan.target !== plan.plan.workout_title ? ` / 狙い: ${displayPlanText(plan.plan.target)}` : ""}
                        </p>
                      </div>
                      <Link href="/workout" className="w-full md:w-auto px-8 py-4 bg-primary text-black font-black rounded-2xl hover:scale-105 transition-transform flex justify-center items-center gap-2 shadow-[0_0_20px_rgba(255,170,0,0.3)]">
                        <Plus className="w-5 h-5" /> 筋トレを開始
                      </Link>
                    </div>
                    
                    <div className="space-y-3">
                      <p className="text-xs font-black text-white/30 tracking-widest mb-4">今日の種目</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {plan.plan.exercises.map((ex, i) => (
                          <div key={`${ex.exercise_id}-${i}`} className="flex flex-col p-4 bg-black/40 rounded-2xl border border-white/5 transition-colors group">
                            <div className="flex items-center gap-4 mb-3">
                              <div className="w-12 h-12 bg-white/5 rounded-xl flex items-center justify-center text-white/20 group-hover:text-primary transition-all">
                                <Dumbbell className="w-6 h-6" />
                              </div>
                              <div className="min-w-0">
                                <span className="block font-bold text-lg text-white/90">{ex.name}</span>
                                <span className="block text-xs text-white/45">{exerciseTargetText(ex)}</span>
                              </div>
                            </div>
                            <button
                              onClick={() => setAltModalData({exIdx: i, exName: ex.name, exId: ex.exercise_id})}
                              disabled={menuSaving}
                              className="text-xs font-bold text-primary opacity-60 hover:opacity-100 flex items-center gap-1 mt-auto self-start bg-primary/10 px-3 py-1.5 rounded-lg border border-primary/20 transition-all disabled:pointer-events-none disabled:opacity-30"
                            >
                              <RefreshCw className="w-3 h-3" /> 種目を変更・AIに相談
                            </button>
                          </div>
                        ))}
                      </div>
                      {menuError && (
                        <p role="alert" className="mt-4 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{menuError}</p>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </section>

        {/* 実績サマリー（直近7日・記録データから算出） */}
        {dashboardData?.stats?.length > 0 && (
          <section className="mb-8">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {dashboardData.stats.map((stat: any) => (
                <div key={stat.label} className="glass rounded-3xl p-5 border border-white/5">
                  <div className="flex items-center gap-2 text-white/40 mb-3">
                    <span className="text-primary">{STAT_ICONS[stat.label] || <Activity className="w-5 h-5" />}</span>
                    <span className="text-xs font-bold tracking-wider">{stat.label}</span>
                  </div>
                  <p className="text-3xl font-black">
                    {stat.value}
                    <span className="text-sm font-bold text-white/40 ml-1">{stat.unit}</span>
                  </p>
                  {stat.trend && <p className="text-xs font-bold text-white/40 mt-1">{stat.label === "体重" || stat.label === "心拍数" ? "前回比" : "前週比"} {stat.trend}</p>}
                </div>
              ))}
            </div>
            <p className="text-[11px] text-white/30 mt-3">直近7日間の記録から算出しています。体重と心拍数は下の身体データに記録された最新値です。</p>
          </section>
        )}

        <div className="mb-8">
          <BodyMeasurements onChanged={() => setDashboardVersion(v => v + 1)} />
        </div>

        {/* 最近の記録 */}
        <section className="glass rounded-[32px] p-6 md:p-10 border border-white/5">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-xl font-bold flex items-center gap-2">
              <Activity className="w-5 h-5 text-secondary" /> 最近のワークアウト
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {dashboardData?.recent_workouts?.length > 0 ? dashboardData.recent_workouts.map((w: any) => (
              <Link key={w.id} href={`/workouts/${w.id}`} className="bg-white/5 rounded-2xl p-5 border border-white/5 hover:bg-white/10 transition-colors group">
                <div className="flex justify-between items-start gap-3 mb-1">
                  <h4 className="font-bold truncate">{w.title}</h4>
                  <ChevronRight className="w-4 h-4 text-white/25 group-hover:text-primary transition-colors flex-shrink-0 mt-0.5" />
                </div>
                <p className="text-xs text-white/40 mb-4">{w.time}</p>
                <div>
                  <span className="text-[10px] font-bold text-white/30 block mb-1">時間</span>
                  <span className="font-medium text-sm">{w.duration}</span>
                </div>
              </Link>
            )) : dashboardData ? (
              <div className="col-span-full text-center py-8 text-white/40 text-sm bg-white/5 rounded-2xl border border-white/5">
                まだ完了したワークアウトはありません。
              </div>
            ) : (
              <div className="col-span-full text-center py-6 text-white/30 text-sm flex items-center justify-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> 記録を読み込み中...
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}


function TrainingPreferencesModal({ initialPreferences, onClose, onSaved }: any) {
  useBodyScrollLock();

  const [preferredEquipment, setPreferredEquipment] = React.useState<string[]>(initialPreferences?.preferred_equipment || []);
  const [avoidedEquipment, setAvoidedEquipment] = React.useState<string[]>(initialPreferences?.avoided_equipment || []);
  const [trainingEnvironment, setTrainingEnvironment] = React.useState(initialPreferences?.training_environment || "ジム");
  const [notes, setNotes] = React.useState(initialPreferences?.notes || "");
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  const togglePreferred = (equipment: string) => {
    setPreferredEquipment(prev => (
      prev.includes(equipment)
        ? prev.filter(item => item !== equipment)
        : [...prev, equipment]
    ));
    setAvoidedEquipment(prev => prev.filter(item => item !== equipment));
  };

  const toggleAvoided = (equipment: string) => {
    setAvoidedEquipment(prev => (
      prev.includes(equipment)
        ? prev.filter(item => item !== equipment)
        : [...prev, equipment]
    ));
    setPreferredEquipment(prev => prev.filter(item => item !== equipment));
  };

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const saved = await apiFetch<any>("/api/preferences", {
        method: 'PUT',
        body: JSON.stringify({
          preferred_equipment: preferredEquipment,
          avoided_equipment: avoidedEquipment,
          training_environment: trainingEnvironment,
          notes,
        })
      });
      onSaved(saved);
    } catch (e) {
      console.error(e);
      setError(apiErrorMessage(e, "設定の保存に失敗しました。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md overflow-hidden overscroll-none">
      <motion.div
        initial={{ opacity: 0, scale: 0.9, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: 20 }}
        className="glass border-secondary/20 w-full max-w-2xl rounded-[32px] overflow-hidden relative shadow-2xl shadow-secondary/10 max-h-[90vh] overflow-y-auto overscroll-contain"
      >
        <button onClick={onClose} className="absolute top-6 right-6 p-2 bg-white/5 rounded-full hover:bg-white/10 transition z-10 text-white/60 hover:text-white">
          <X className="w-5 h-5" />
        </button>

        <div className="p-8 pb-28 sm:pb-8">
          <div className="w-16 h-16 bg-secondary/20 rounded-2xl flex items-center justify-center mb-6">
            <Settings className="w-8 h-8 text-secondary" />
          </div>
          <h2 className="text-2xl font-bold mb-2">トレーニング設定</h2>
          <p className="text-white/60 text-sm mb-6 leading-relaxed">
            AIが月間プランを作る時に参照します。よく使う器具や避けたい器具を入れておくと、現実にやりやすいメニューになります。
          </p>

          <div className="space-y-6 mb-8">
            <div className="space-y-3">
              <label className="text-xs font-black tracking-widest text-white/40 ml-1">トレーニング環境</label>
              <div className="grid grid-cols-3 gap-2">
                {ENVIRONMENT_OPTIONS.map(option => (
                  <button
                    key={option}
                    onClick={() => setTrainingEnvironment(option)}
                    className={`py-3 px-2 rounded-2xl border text-center font-bold text-sm transition-all ${
                      trainingEnvironment === option
                        ? 'bg-secondary/20 border-secondary text-secondary'
                        : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <EquipmentPicker
              label="優先する器具"
              selected={preferredEquipment}
              onToggle={togglePreferred}
              activeClassName="bg-primary/20 border-primary text-primary"
            />

            <EquipmentPicker
              label="避けたい器具"
              selected={avoidedEquipment}
              onToggle={toggleAvoided}
              activeClassName="bg-red-500/20 border-red-500/40 text-red-200"
            />

            <div className="space-y-2">
              <label className="text-xs font-black tracking-widest text-white/40 ml-1">メモ</label>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full min-h-[110px] bg-black/40 border border-white/10 rounded-2xl px-5 py-4 focus:outline-none focus:border-secondary/50 text-sm"
                placeholder="例: スミスマシンはよく空いてる、懸垂バーなし、脚の日はマシン多めがいい"
              />
            </div>
          </div>

          {error && (
            <div className="mb-6 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200 whitespace-pre-line">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              onClick={onClose}
              className="py-4 bg-white/10 text-white font-bold rounded-2xl hover:bg-white/15 transition-all"
            >
              キャンセル
            </button>
            <button
              onClick={save}
              disabled={saving}
              className="py-4 bg-secondary text-black font-black rounded-2xl hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50 disabled:pointer-events-none flex items-center justify-center gap-2"
            >
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Settings className="w-5 h-5" />}
              保存する
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

function EquipmentPicker({ label, selected, onToggle, activeClassName }: any) {
  return (
    <div className="space-y-3">
      <label className="text-xs font-black tracking-widest text-white/40 ml-1">{label}</label>
      <div className="flex flex-wrap gap-2">
        {EQUIPMENT_OPTIONS.map(equipment => (
          <button
            key={equipment}
            onClick={() => onToggle(equipment)}
            className={`px-4 py-2 rounded-xl border text-sm font-bold transition-all ${
              selected.includes(equipment)
                ? activeClassName
                : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'
            }`}
          >
            {equipment}
          </button>
        ))}
      </div>
    </div>
  );
}


export function MonthlyPlanModal({ onClose, onPlanGenerated, onDismissMonth, month = formatPlanMonth(new Date()) }: any) {
  useBodyScrollLock();
  const { enabled: aiEnabled, isEnabled } = useAISettings();

  const [motivation, setMotivation] = React.useState("健康維持");
  const [frequency, setFrequency] = React.useState("週3-4回");
  const [restDays, setRestDays] = React.useState<number[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const generateInFlightRef = React.useRef(false);
  const generateAbortRef = React.useRef<AbortController | null>(null);
  const generateRequestRef = React.useRef(0);
  const canGenerate = restDays.length < 7;

  React.useEffect(() => () => generateAbortRef.current?.abort(), []);
  React.useEffect(() => {
    if (aiEnabled) return;
    generateAbortRef.current?.abort();
    generateRequestRef.current++;
    generateInFlightRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- AI OFFで通信を中断した直後に待機表示も解除する。
    setLoading(false);
    setError("");
  }, [aiEnabled]);

  const toggleRestDay = (day: number) => {
    setRestDays(prev => (
      prev.includes(day)
        ? prev.filter(value => value !== day)
        : [...prev, day].sort((a, b) => a - b)
    ));
  };

  const generatePlan = async () => {
    if (!canGenerate || !isEnabled()) return;
    if (generateInFlightRef.current) return;
    const controller = new AbortController();
    generateAbortRef.current = controller;
    const requestID = ++generateRequestRef.current;
    const isCurrent = () => isEnabled() && !controller.signal.aborted && requestID === generateRequestRef.current;
    generateInFlightRef.current = true;
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch<any>(`/api/monthly-plans/${month}/generate`, {
        method: 'POST',
        signal: controller.signal,
        timeoutMs: apiTimeouts.aiLongMs,
        body: JSON.stringify({
          motivation,
          frequency,
          rest_days: restDays
        })
      });
      if (isCurrent()) onPlanGenerated(data);
    } catch (e) {
      if (isCurrent()) setError(apiErrorMessage(e, "月間プランの作成に失敗しました。"));
    } finally {
      if (isCurrent()) {
        generateInFlightRef.current = false;
        setLoading(false);
      }
    }
  };

  const motivationOptions = [
    { id: "健康維持", label: "健康維持 / 気軽に", desc: "無理なく続けたい" },
    { id: "筋肉を大きく", label: "筋肉を大きく", desc: "ボディメイク重視" },
    { id: "本気", label: "本気で追い込む", desc: "限界突破したい" }
  ];

  const frequencyOptions = [
    { id: "週1-2回", label: "週1〜2回" },
    { id: "週3-4回", label: "週3〜4回" },
    { id: "週5-6回", label: "週5〜6回" }
  ];

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md overflow-hidden overscroll-none">
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="月間プラン"
        initial={{ opacity: 0, scale: 0.9, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: 20 }}
        className="glass border-primary/20 w-full max-w-lg rounded-[32px] overflow-hidden relative shadow-2xl shadow-primary/10 max-h-[90vh] overflow-y-auto overscroll-contain"
      >
        <button onClick={onClose} aria-label="閉じる" className="absolute top-6 right-6 p-2 bg-white/5 rounded-full hover:bg-white/10 transition z-10 text-white/60 hover:text-white">
          <X className="w-5 h-5" />
        </button>
        
        <div className="p-8 pb-28 sm:pb-8">
          <div className="w-16 h-16 bg-primary/20 rounded-2xl flex items-center justify-center mb-6">
            <Calendar className="w-8 h-8 text-primary" />
          </div>
          <h2 className="text-2xl font-bold mb-2 pr-8">今月の月間プラン</h2>
          <p className="text-white/60 text-sm mb-6 leading-relaxed">
            今月の目標やペースに合わせて、AIで月間プランを作成できます。
          </p>
          <div className="mb-6 space-y-3">
            <AIToggle />
            {!aiEnabled && <p className="text-sm text-white/60">AIはOFFです。プランを作成するときはONにしてください。</p>}
            <Link href="/workout" onClick={onClose} className="block rounded-2xl bg-white/10 px-4 py-3 text-center font-bold hover:bg-white/15">
              プランなしで記録を始める
            </Link>
            {onDismissMonth && (
              <button onClick={onDismissMonth} className="w-full rounded-2xl border border-white/20 px-4 py-3 text-sm text-white/70 hover:bg-white/10">
                今月は次回以降表示しない
              </button>
            )}
          </div>
          
          <div className="space-y-6 mb-8">
            <div className="space-y-3">
              <label className="text-xs font-black tracking-widest text-white/40 ml-1">今月のモチベーション</label>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                {motivationOptions.map(opt => (
                  <button
                    key={opt.id}
                    onClick={() => setMotivation(opt.id)}
                    className={`p-3 rounded-2xl border text-left transition-all ${
                      motivation === opt.id 
                        ? 'bg-primary/20 border-primary text-white shadow-[0_0_15px_rgba(255,255,255,0.1)]' 
                        : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'
                    }`}
                  >
                    <div className={`font-bold text-sm mb-1 ${motivation === opt.id ? 'text-primary' : ''}`}>{opt.label}</div>
                    <div className="text-[10px] opacity-70">{opt.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <label className="text-xs font-black tracking-widest text-white/40 ml-1">通える頻度（目安）</label>
              <div className="grid grid-cols-3 gap-2">
                {frequencyOptions.map(opt => (
                  <button
                    key={opt.id}
                    onClick={() => setFrequency(opt.id)}
                    className={`py-3 px-2 rounded-2xl border text-center font-bold text-sm transition-all ${
                      frequency === opt.id 
                        ? 'bg-primary/20 border-primary text-white' 
                        : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <label className="text-xs font-black tracking-widest text-white/40 ml-1">休みたい曜日（任意）</label>
              <div className="grid grid-cols-7 gap-2">
                {WEEKDAY_OPTIONS.map(day => (
                  <button
                    key={day.value}
                    onClick={() => toggleRestDay(day.value)}
                    className={`aspect-square rounded-2xl border text-center font-black text-sm transition-all ${
                      restDays.includes(day.value)
                        ? 'bg-secondary/20 border-secondary text-secondary'
                        : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10'
                    }`}
                  >
                    {day.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-white/40 leading-relaxed">
                選んだ曜日は休息日として避けます。生活リズム優先でOKです。
              </p>
              {!canGenerate && (
                <p className="text-[11px] text-red-300 leading-relaxed">
                  すべての曜日が休息日になっています。少なくとも1日は候補日を残してください。
                </p>
              )}
            </div>
          </div>

          {aiEnabled && error && (
            <div className="mb-6 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200 whitespace-pre-line">
              {error}
            </div>
          )}

          <button 
            onClick={generatePlan}
            disabled={loading || !canGenerate || !aiEnabled}
            className="group relative w-full py-5 mt-2 bg-primary text-black font-black rounded-2xl shadow-[0_0_30px_rgba(255,170,0,0.5)] hover:shadow-[0_0_50px_rgba(255,170,0,0.7)] hover:scale-[1.02] active:scale-[0.98] transition-all duration-300 disabled:opacity-50 disabled:pointer-events-none tracking-widest overflow-hidden"
          >
            {/* Shimmer effect inside button */}
            <div className="absolute inset-0 -translate-x-full group-hover:animate-[shimmer_1.5s_infinite] bg-gradient-to-r from-transparent via-white/30 to-transparent skew-x-12" />
            
            <div className="relative z-10 flex flex-col items-center justify-center gap-1">
              {loading ? (
                <Loader2 className="w-7 h-7 animate-spin" />
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xl">決定してプランを作成</span>
                  <Sparkles className="w-6 h-6" />
                </div>
              )}
            </div>
          </button>
        </div>
      </motion.div>
    </div>
  );
}
