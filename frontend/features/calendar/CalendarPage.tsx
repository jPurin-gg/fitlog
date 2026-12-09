"use client";

import React, { useEffect, useState } from "react";
import { ArrowLeft, Calendar as CalendarIcon, ChevronLeft, ChevronRight, Dumbbell, Sparkles, Check, Plus, Trash2, Save, Loader2, X, ExternalLink } from "lucide-react";
import Link from "next/link";
import { motion } from "framer-motion";
import { NumericInput } from "@/components/NumericInput";
import { ExerciseSelectorModal } from "@/features/exercises/components/ExerciseSelectorModal";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import { ApiError, apiErrorMessage, apiFetch } from "@/lib/api";
import { displayPlanText, formatPlanMonth } from "@/lib/fitlog";
import { isFutureDateKey, monthKeyOf, toDateKey } from "@/features/today/date";
import { useToday } from "@/features/today/useToday";
import { fieldKey, numberToInput, toPlanExerciseDraft, toWorkoutSetDraft, validatePlanDraft, validateWorkoutSets, withoutFieldError, type FieldErrors, type PlanExerciseDraft, type WorkoutSetDraft } from "./editorDrafts";
import type { CalendarPlan, CalendarWorkout, DayRoutine, MonthlyPlan, PlannedWorkoutDay, WorkedOutDay } from "./types";

function dateFromPlanMonth(planMonth: string) {
  const [year, month] = planMonth.split("-").map(Number);
  return new Date(year, (month || 1) - 1, 1);
}

const WEEKDAY_OPTIONS = [
  { value: 0, label: "日曜" },
  { value: 1, label: "月曜" },
  { value: 2, label: "火曜" },
  { value: 3, label: "水曜" },
  { value: 4, label: "木曜" },
  { value: 5, label: "金曜" },
  { value: 6, label: "土曜" },
];

function weekdayLabels(days?: number[]) {
  if (!days || days.length === 0) return "";
  return WEEKDAY_OPTIONS
    .filter(day => days.includes(day.value))
    .map(day => day.label)
    .join("・");
}

export default function CalendarPage() {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [plan, setPlan] = useState<MonthlyPlan | null>(null);
  const [planHistory, setPlanHistory] = useState<MonthlyPlan[]>([]);
  const [plannedWeekDays, setPlannedWeekDays] = useState<number[]>([]);
  const [workedOutDates, setWorkedOutDates] = useState<number[]>([]);
  const [workedOutDays, setWorkedOutDays] = useState<WorkedOutDay[]>([]);
  const [plannedDays, setPlannedDays] = useState<PlannedWorkoutDay[]>([]);
  const [editingDate, setEditingDate] = useState<string | null>(null);
  // 選んだ日はグリッドの下に内容を出す。初期値は今日で、別の月を表示中は未選択として扱う。
  const [chosenDateKey, setSelectedDateKey] = useState<string | null>(null);
  const selectedPlanMonth = formatPlanMonth(currentDate);
  // 「今日」と過去・未来の判定はサーバー（APP_TIMEZONE）の日付だけを使う。
  const { today: serverToday } = useToday();
  const todayKey = serverToday?.date ?? null;
  const selectedDateKey = chosenDateKey ?? todayKey ?? "";
  const todayMonth = todayKey ? monthKeyOf(todayKey) : null;
  const initialMonthRef = React.useRef(selectedPlanMonth);

  useEffect(() => {
    const initialMonth = initialMonthRef.current;
    if (!todayMonth || !initialMonth) return;
    initialMonthRef.current = "";
    // 初期表示の月だけサーバーの今月に合わせる。利用者が移動した後は動かさない。
    setCurrentDate(prev => (
      formatPlanMonth(prev) === initialMonth && todayMonth !== initialMonth
        ? dateFromPlanMonth(todayMonth)
        : prev
    ));
  }, [todayMonth]);

  const refreshCalendarData = React.useCallback(() => {
    return apiFetch<{ worked_out_dates?: number[]; worked_out_days?: WorkedOutDay[]; planned_days?: PlannedWorkoutDay[] }>(`/api/calendar?year=${currentDate.getFullYear()}&month=${currentDate.getMonth() + 1}`)
      .then(data => {
        if (data && data.worked_out_dates) {
          setWorkedOutDates(data.worked_out_dates);
        } else {
          setWorkedOutDates([]);
        }
        if (data && data.worked_out_days) {
          setWorkedOutDays(data.worked_out_days);
        } else {
          setWorkedOutDays([]);
        }
        if (data && data.planned_days) {
          setPlannedDays(data.planned_days);
        } else {
          setPlannedDays([]);
        }
      })
      .catch(err => console.error("Failed to fetch calendar data:", err));
  }, [currentDate]);

  useEffect(() => {
    apiFetch<MonthlyPlan[]>("/api/monthly-plans")
      .then(data => setPlanHistory(Array.isArray(data) ? data : []))
      .catch(err => console.error("Failed to fetch monthly plan history:", err));
  }, []);

  useEffect(() => {
    apiFetch<MonthlyPlan>(`/api/monthly-plans/${selectedPlanMonth}`)
      .then(data => {
        setPlan(data);
        setPlannedWeekDays(data.recommended_days || [1, 3, 5]);
      })
      .catch(err => {
        if (err instanceof ApiError && err.status === 404) {
          setPlan(null);
          setPlannedWeekDays([]);
          return;
        }
        console.error("Failed to fetch monthly plan:", err);
      });

    refreshCalendarData();
  }, [refreshCalendarData, selectedPlanMonth]);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const isSelectedCurrentMonth = selectedPlanMonth === todayMonth;

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDayOfMonth = new Date(year, month, 1).getDay();

  const days: (number | null)[] = [];
  for (let i = 0; i < firstDayOfMonth; i++) {
    days.push(null);
  }
  for (let i = 1; i <= daysInMonth; i++) {
    days.push(i);
  }

  const getDayStatus = (dateNum: number | null) => {
    if (!dateNum) return { isToday: false, isWorkedOut: false, isPlanned: false, type: "", workoutId: null as number | null };
    const dateObj = new Date(year, month, dateNum);
    const dateKey = toDateKey(year, month, dateNum);
    const isToday = dateKey === todayKey;
    const isWorkedOut = workedOutDates.includes(dateNum);
    
    const plannedDay = plannedDays.find(d => d.date === dateNum);
    const dow = dateObj.getDay();
    const plannedIdx = plannedWeekDays.indexOf(dow);
    const isPlanned = plannedIdx !== -1 || Boolean(plannedDay);

    let plannedTarget = "";
    if (plannedDay?.target) {
      plannedTarget = plannedDay.target;
    } else if (isPlanned && plan?.weekly_routine?.[plannedIdx]) {
      plannedTarget = plan.weekly_routine[plannedIdx].target;
      // カレンダー内に収まるよう、代表的な分割名は短く表示する。
      if (plannedTarget.includes("Push")) plannedTarget = "押す日";
      if (plannedTarget.includes("Pull")) plannedTarget = "引く日";
      if (plannedTarget.includes("Legs")) plannedTarget = "脚の日";
    }

    const workedOutDay = workedOutDays.find(d => d.date === dateNum);
    const type = workedOutDay ? displayPlanText(workedOutDay.type) : "";
    const workoutId = workedOutDay?.workout_id || null;

    return { 
      isToday, 
      isWorkedOut, 
      type,
      workoutId,
      plannedTarget,
      isPlanned: isPlanned && !isWorkedOut && (!isSelectedCurrentMonth || (todayKey !== null && dateKey >= todayKey))
    };
  };

  const weekDayNames = ["日", "月", "火", "水", "木", "金", "土"];
  const moveMonth = (offset: number) => {
    setCurrentDate(prev => new Date(prev.getFullYear(), prev.getMonth() + offset, 1));
  };
  const dateKeyOf = (day: number) => `${selectedPlanMonth}-${String(day).padStart(2, "0")}`;
  const selectedDay = selectedDateKey.startsWith(`${selectedPlanMonth}-`) ? Number(selectedDateKey.slice(-2)) : null;
  const selectedStatus = selectedDay ? getDayStatus(selectedDay) : null;
  const selectedIsFuture = todayKey !== null && isFutureDateKey(selectedDateKey, todayKey);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-white px-3 py-4 sm:p-4 md:p-8 font-sans selection:bg-primary/30">
      <div className="fixed top-[-10%] left-[-10%] w-[40%] h-[40%] bg-primary/10 blur-[120px] rounded-full pointer-events-none" />
      <div className="fixed bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-secondary/10 blur-[120px] rounded-full pointer-events-none" />

      <main className="max-w-5xl mx-auto relative z-10">
        <header className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between mb-10">
          <div className="flex items-center gap-4">
            <Link href="/" className="p-3 glass rounded-2xl hover:bg-white/10 transition-colors">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="text-3xl font-bold tracking-tight">カレンダー</h1>
              <p className="text-white/50">月間プランと実施記録</p>
            </div>
          </div>
          <button
            onClick={() => todayMonth && setCurrentDate(dateFromPlanMonth(todayMonth))}
            disabled={!todayMonth}
            className="self-start sm:self-auto px-4 py-2 bg-white/5 border border-white/10 rounded-xl text-xs font-bold text-white/60 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40 disabled:pointer-events-none"
          >
            今月へ戻る
          </button>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2">
            <div className="glass rounded-3xl sm:rounded-[32px] px-2 py-4 sm:p-6 lg:p-8">
              <div className="flex flex-col gap-4 px-1 sm:px-0 sm:flex-row sm:items-center sm:justify-between mb-6 sm:mb-8">
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => moveMonth(-1)}
                    className="w-11 h-11 flex-shrink-0 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                    aria-label="前の月"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <h2 className="text-xl md:text-2xl font-black tracking-widest text-primary flex items-center gap-3">
                    <CalendarIcon className="w-5 h-5 md:w-6 md:h-6" />
                    {currentDate.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long' })}
                  </h2>
                  <button
                    onClick={() => moveMonth(1)}
                    className="w-11 h-11 flex-shrink-0 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                    aria-label="次の月"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
                
                <div className="flex flex-wrap gap-4 text-[10px] md:text-xs font-bold text-white/60">
                  <div className="flex items-center gap-1 md:gap-2">
                    <div className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-green-500 shadow-[0_0_10px_rgba(34,197,94,0.5)]"></div>
                    実施済み
                  </div>
                  <div className="flex items-center gap-1 md:gap-2">
                    <div className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-primary shadow-[0_0_10px_rgba(255,170,0,0.5)]"></div>
                    予定
                  </div>
                  <div className="flex items-center gap-1 md:gap-2">
                    <div className="w-2 h-2 md:w-3 md:h-3 rounded-full border-2 border-white"></div>
                    今日
                  </div>
                  <div className="flex items-center gap-1 md:gap-2">
                    <div className="w-2 h-2 md:w-3 md:h-3 rounded-sm border-2 border-secondary"></div>
                    選択中
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1 sm:gap-2 lg:gap-4 mb-2 sm:mb-4">
                {weekDayNames.map(day => (
                  <div key={day} className="text-center text-[10px] font-black text-white/30 tracking-widest">
                    {day}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1 sm:gap-2 lg:gap-4">
                {days.map((day, idx) => {
                  if (!day) return <div key={`empty-${idx}`} aria-hidden="true" />;
                  
                  const status = getDayStatus(day);
                  const dateKey = dateKeyOf(day);
                  const selected = day === selectedDay;
                  
                  let bgClass = "bg-white/5 border-white/5";
                  let textClass = "text-white/50";
                  
                  if (status.isWorkedOut) {
                    bgClass = "bg-green-500/20 border-green-500/30 ring-1 ring-green-500/50";
                    textClass = "text-green-400 font-bold";
                  } else if (status.isPlanned) {
                    bgClass = "bg-primary/20 border-primary/30 ring-1 ring-primary/50";
                    textClass = "text-primary font-bold";
                  }
                  
                  if (status.isToday) {
                    bgClass += " ring-2 ring-white ring-offset-1 sm:ring-offset-2 ring-offset-[#0a0a0a]";
                    textClass = "text-white font-black";
                  }

                  // 狭い幅では点だけを出し、広い幅でだけ短いラベルを1行で添える（10px以上・はみ出しは省略）。
                  const label = status.isWorkedOut ? status.type : status.isPlanned ? status.plannedTarget : "";
                  const dotClass = status.isWorkedOut ? "bg-green-400" : status.isPlanned ? "bg-primary" : "";
                  const accessibleStatus = status.isWorkedOut
                    ? ` 実施済み ${status.type}`
                    : status.isPlanned ? ` 予定 ${status.plannedTarget}` : "";

                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => setSelectedDateKey(dateKey)}
                      aria-pressed={selected}
                      aria-current={status.isToday ? "date" : undefined}
                      aria-label={`${dateKey}${accessibleStatus}`.trim()}
                      className="block min-w-0 text-left"
                    >
                      <motion.div
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ delay: idx * 0.01 }}
                        data-testid="calendar-day-cell"
                        className={`relative aspect-square min-w-0 overflow-hidden rounded-xl sm:rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all hover:scale-105 cursor-pointer ${bgClass}`}
                      >
                        {status.isPlanned && !status.isWorkedOut && (
                          <div className="absolute inset-0 bg-gradient-to-tr from-primary/10 to-transparent opacity-50" />
                        )}
                        {selected && (
                          <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] border-2 border-secondary" />
                        )}

                        <span className={`relative text-sm leading-none md:text-xl lg:text-2xl ${textClass}`}>{day}</span>

                        <span aria-hidden="true" className="relative flex h-1.5 max-w-full items-center justify-center md:h-4">
                          {dotClass && <span className={`h-1.5 w-1.5 rounded-full md:hidden ${dotClass} ${status.isToday && status.isPlanned ? "animate-pulse" : ""}`} />}
                          {(status.isWorkedOut || status.isPlanned) && (
                            <span className={`hidden md:block max-w-full truncate px-1 text-[10px] lg:text-xs font-black leading-4 ${status.isWorkedOut ? "text-green-300" : "text-primary"}`}>
                              {label || <Dumbbell className="h-3 w-3" />}
                            </span>
                          )}
                        </span>
                      </motion.div>
                    </button>
                  );
                })}
              </div>

              {/* 選んだ日の内容はセルに詰め込まず、グリッドの下に出す */}
              <section aria-label="選択した日の内容" aria-live="polite" className="mt-4 rounded-2xl border border-white/10 bg-black/30 p-4">
                {selectedDay && selectedStatus ? (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-black text-primary">
                        {new Date(year, month, selectedDay).toLocaleDateString("ja-JP", { month: "long", day: "numeric", weekday: "short" })}
                        {selectedStatus.isToday && <span className="ml-2 text-xs text-white/60">今日</span>}
                      </h3>
                      <ul className="mt-2 space-y-1 text-sm text-white/80">
                        {selectedStatus.isWorkedOut && (
                          <li className="flex items-center gap-2">
                            <span aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-green-400" />
                            <span className="break-words">実施済み: {selectedStatus.type || "筋トレ"}</span>
                          </li>
                        )}
                        {selectedStatus.isPlanned && (
                          <li className="flex items-center gap-2">
                            <span aria-hidden="true" className="h-2 w-2 flex-shrink-0 rounded-full bg-primary" />
                            <span className="break-words">予定: {selectedStatus.plannedTarget || "トレーニング"}</span>
                          </li>
                        )}
                        {!selectedStatus.isWorkedOut && !selectedStatus.isPlanned && (
                          <li className="text-white/45">記録・予定はありません</li>
                        )}
                      </ul>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {selectedStatus.workoutId && (
                        <Link
                          href={`/workouts/${selectedStatus.workoutId}`}
                          aria-label="選択した日の詳細"
                          className="min-h-11 px-4 rounded-xl border border-white/10 bg-white/5 text-sm font-bold text-white/70 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2"
                        >
                          詳細 <ExternalLink className="h-4 w-4" />
                        </Link>
                      )}
                      <button
                        type="button"
                        onClick={() => setEditingDate(selectedDateKey)}
                        disabled={!todayKey}
                        aria-label={`${selectedDateKey} の${selectedIsFuture ? "予定" : "記録"}を編集`}
                        className="min-h-11 px-4 rounded-xl bg-primary text-sm font-black text-black hover:scale-[1.02] active:scale-[0.98] transition-all"
                      >
                        {selectedIsFuture ? "予定を編集" : "記録を編集"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-white/45">日付を選ぶと、その日の記録や予定をここに表示します。</p>
                )}
              </section>
            </div>
          </div>

          <div className="space-y-6">
            <div className="glass rounded-[32px] p-6 lg:p-8">
              <div className="flex items-center justify-between gap-3 mb-5">
                <div>
                  <h2 className="text-lg font-bold tracking-tight">プラン履歴</h2>
                  <p className="text-xs text-white/40">過去月のプランを閲覧</p>
                </div>
                <span className="text-[10px] font-black text-white/30 bg-white/5 px-2 py-1 rounded-md">
                  {planHistory.length}
                </span>
              </div>

              {planHistory.length > 0 ? (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {planHistory.map(historyPlan => {
                    const active = historyPlan.plan_month === selectedPlanMonth;
                    return (
                      <button
                        key={historyPlan.id || historyPlan.plan_month}
                        onClick={() => historyPlan.plan_month && setCurrentDate(dateFromPlanMonth(historyPlan.plan_month))}
                        className={`w-full text-left p-3 rounded-2xl border transition-all ${
                          active
                            ? "bg-primary/20 border-primary/40 text-white"
                            : "bg-white/5 border-white/5 text-white/60 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <div className="flex justify-between items-start gap-3">
                          <div>
                            <div className="text-xs font-black text-primary mb-1">{historyPlan.plan_month}</div>
                            <div className="text-sm font-bold leading-tight">{displayPlanText(historyPlan.plan_name)}</div>
                          </div>
                          {historyPlan.plan_month === todayMonth && (
                            <span className="text-[9px] font-black text-black bg-primary px-2 py-0.5 rounded-full">今月</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-white/40 text-sm leading-relaxed">
                  まだ保存済みの月間プランがありません。ホームで今月のプランを作成すると、ここに履歴として残ります。
                </p>
              )}
            </div>

            <div className="glass rounded-[32px] p-6 lg:p-8 border-l-4 border-primary">
              <div className="flex items-center gap-2 text-primary font-bold mb-4 text-sm tracking-widest">
                <Sparkles className="w-5 h-5" /> {isSelectedCurrentMonth ? "今月のプラン" : "過去のプラン"}
              </div>
              {plan ? (
                <div>
                  <h3 className="text-xl font-bold mb-2 tracking-tight">{displayPlanText(plan.plan_name)}</h3>
                  <div className="px-3 py-1 glass bg-white/5 rounded-lg inline-block text-xs font-bold text-white/70 mb-6">
                    {plan.plan_month || selectedPlanMonth} / {plan.frequency}
                  </div>
                  {plan.rest_days && plan.rest_days.length > 0 && (
                    <div className="mb-6 rounded-2xl border border-secondary/20 bg-secondary/10 px-4 py-3 text-sm text-secondary">
                      休息日: {weekdayLabels(plan.rest_days)}
                    </div>
                  )}
                  
                  <div className="space-y-3">
                    {plan.weekly_routine.map((r: DayRoutine, i: number) => (
                      <div key={i} className="bg-black/30 p-4 rounded-xl border border-white/5 relative overflow-hidden group hover:border-primary/30 transition-colors">
                        <div className="absolute left-0 top-0 bottom-0 w-1 bg-primary/20 group-hover:bg-primary transition-colors" />
                        <div className="flex justify-between items-start mb-2">
                          <span className="text-[10px] font-black text-primary bg-primary/10 px-2 py-0.5 rounded-md">{displayPlanText(r.day_name)}</span>
                        </div>
                        <div className="font-bold text-sm mb-2">{displayPlanText(r.target)}</div>
                        <div className="flex flex-wrap gap-1">
                          {r.example_exercises.map((ex: string, eIdx: number) => (
                            <span key={eIdx} className="text-[10px] text-white/60 bg-white/5 px-2 py-1 rounded-md">
                              {ex}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-white/40 text-sm">
                  {selectedPlanMonth} のプランはまだありません。<br/>
                  今月分はホームから生成できます。
                </p>
              )}
            </div>
            
            <motion.div 
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => todayKey && setEditingDate(todayKey)}
              className="glass rounded-2xl p-6 bg-gradient-to-r from-green-500/10 to-transparent border-green-500/30 cursor-pointer flex justify-between items-center group"
            >
              <div>
                <h4 className="font-bold text-green-400 mb-1 group-hover:text-green-300 transition-colors">今日の記録</h4>
                <p className="text-xs text-white/50">今日を実施済みにする</p>
              </div>
              <div className="w-10 h-10 rounded-full bg-green-500/20 text-green-400 flex items-center justify-center group-hover:bg-green-500 group-hover:text-black transition-all">
                <Check className="w-5 h-5 font-bold" />
              </div>
            </motion.div>
          </div>
        </div>
      </main>
      {editingDate && todayKey && isFutureDateKey(editingDate, todayKey) && (
        <CalendarPlanEditor
          date={editingDate}
          onClose={() => setEditingDate(null)}
          onSaved={() => {
            refreshCalendarData();
            setEditingDate(null);
          }}
        />
      )}
      {editingDate && todayKey && !isFutureDateKey(editingDate, todayKey) && (
        <CalendarWorkoutEditor
          date={editingDate}
          onClose={() => setEditingDate(null)}
          onSaved={() => {
            refreshCalendarData();
            setEditingDate(null);
          }}
        />
      )}
    </div>
  );
}

function numericFieldClass(invalid: boolean) {
  return `w-full bg-white/5 border rounded-xl px-3 py-2 focus:outline-none ${invalid ? "border-red-400/70 focus:border-red-300" : "border-white/10 focus:border-primary/50"}`;
}

export function CalendarWorkoutEditor({
  date,
  onClose,
  onSaved,
}: {
  date: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  useBodyScrollLock();
  const [workout, setWorkout] = useState<CalendarWorkout | null>(null);
  const [title, setTitle] = useState("筋トレ");
  const [sets, setSets] = useState<WorkoutSetDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [showExerciseSelector, setShowExerciseSelector] = useState(false);
  const fieldID = React.useId();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 日付変更時は取得前に読み込み表示へ戻す。
    setLoading(true);
    setError("");
    apiFetch<CalendarWorkout>(`/api/workouts/by-date/${date}`)
      .then((data: CalendarWorkout) => {
        setWorkout(data);
        setTitle(data.title || "筋トレ");
        setSets(Array.isArray(data.sets) ? data.sets.map(toWorkoutSetDraft) : []);
      })
      .catch(err => {
        if (err instanceof ApiError && err.status === 404) {
          setWorkout({ workout_id: 0, date, title: "筋トレ", sets: [] });
          setTitle("筋トレ");
          setSets([]);
          return;
        }
        console.error(err);
        setError(apiErrorMessage(err, "記録の取得に失敗しました。"));
      })
      .finally(() => setLoading(false));
  }, [date]);

  const addExercise = (exercise: { id: string; name: string }) => {
    setSets(prev => [
      ...prev,
      {
        exercise_id: exercise.id,
        exercise_name: exercise.name,
        // 0から始めると続けて打った値が「060」になるため、重量は空欄から入力する。
        weight: "",
        reps: "10",
        set_order: prev.length + 1,
        feeling: "",
      },
    ]);
    setShowExerciseSelector(false);
  };

  const updateSet = (index: number, patch: Partial<WorkoutSetDraft>) => {
    setSets(prev => prev.map((set, i) => i === index ? { ...set, ...patch } : set));
    setFieldErrors(prev => Object.keys(patch).reduce((next, field) => withoutFieldError(next, fieldKey(index, field)), prev));
  };

  const removeSet = (index: number) => {
    setSets(prev => prev.filter((_, i) => i !== index).map((set, i) => ({ ...set, set_order: i + 1 })));
    setFieldErrors({});
  };

  const save = async () => {
    if (saving) return;
    const { payload: validSets, errors } = validateWorkoutSets(sets);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setError("入力内容を確認してください。空欄の数値は保存できません。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const payload = { title, sets: validSets };
      await apiFetch<CalendarWorkout>(`/api/workouts/by-date/${date}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      onSaved();
    } catch (err) {
      console.error(err);
      setError(apiErrorMessage(err, "保存時に通信エラーが発生しました。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-md p-4 flex items-center justify-center overflow-hidden overscroll-none" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[90vh] overflow-hidden rounded-[28px] border border-white/10 bg-[#111] shadow-2xl text-white" onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-white/10 flex items-start justify-between gap-4 bg-[#171717]">
          <div>
            <div className="text-xs font-black text-primary mb-1">{date}</div>
            <h2 className="text-xl font-black tracking-tight">記録を編集</h2>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-white/50 hover:text-white hover:bg-white/10 transition-colors" aria-label="閉じる">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 md:p-6 overflow-y-auto max-h-[calc(90vh-88px)] space-y-5">
          {loading ? (
            <div className="py-16 flex justify-center text-primary">
              <Loader2 className="w-7 h-7 animate-spin" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3">
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-white/40">タイトル</label>
                  <input
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 focus:outline-none focus:border-primary/50"
                    placeholder="例: 胸の日"
                  />
                </div>
                {workout?.workout_id && (
                  <Link
                    href={`/workouts/${workout.workout_id}`}
                    className="self-end px-4 py-3 rounded-2xl bg-white/5 border border-white/10 text-sm font-bold text-white/70 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center gap-2"
                  >
                    詳細 <ExternalLink className="w-4 h-4" />
                  </Link>
                )}
              </div>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold">セット</h3>
                  <p className="text-xs text-white/40">種目を検索して、重量・回数・感想を保存できます。</p>
                </div>
                <button
                  onClick={() => setShowExerciseSelector(true)}
                  className="px-4 py-2 rounded-xl bg-primary text-black text-sm font-black hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" /> 種目
                </button>
              </div>

              {sets.length === 0 ? (
                <button
                  onClick={() => setShowExerciseSelector(true)}
                  className="w-full min-h-40 rounded-3xl border border-dashed border-white/15 bg-white/[0.03] text-white/50 hover:text-white hover:border-primary/40 transition-colors flex flex-col items-center justify-center gap-3"
                >
                  <Dumbbell className="w-8 h-8 text-primary" />
                  種目を追加して記録を作成
                </button>
              ) : (
                <div className="space-y-3">
                  {sets.map((set, index) => (
                    <div key={`${set.exercise_id}-${index}`} className="rounded-2xl border border-white/10 bg-black/30 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[10px] font-black text-primary">{index + 1}セット目</div>
                          <div className="font-bold">{set.exercise_name || set.exercise_id}</div>
                        </div>
                        <button
                          onClick={() => removeSet(index)}
                          className="p-2 rounded-xl text-white/40 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                          aria-label="セットを削除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-[120px_120px_1fr] gap-3">
                        <div className="space-y-1">
                          <label htmlFor={`${fieldID}-${index}-weight`} className="text-[10px] font-black text-white/40">重量 kg</label>
                          <NumericInput
                            id={`${fieldID}-${index}-weight`}
                            kind="decimal"
                            value={set.weight}
                            onValueChange={weight => updateSet(index, { weight })}
                            onEnter={() => void save()}
                            error={fieldErrors[fieldKey(index, "weight")]}
                            placeholder="0"
                            className={numericFieldClass(Boolean(fieldErrors[fieldKey(index, "weight")]))}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor={`${fieldID}-${index}-reps`} className="text-[10px] font-black text-white/40">回数</label>
                          <NumericInput
                            id={`${fieldID}-${index}-reps`}
                            kind="integer"
                            value={set.reps}
                            onValueChange={reps => updateSet(index, { reps })}
                            onEnter={() => void save()}
                            error={fieldErrors[fieldKey(index, "reps")]}
                            className={numericFieldClass(Boolean(fieldErrors[fieldKey(index, "reps")]))}
                          />
                        </div>
                        <label className="space-y-1 col-span-2 md:col-span-1">
                          <span className="text-[10px] font-black text-white/40">感想</span>
                          <input
                            value={set.feeling}
                            onChange={e => updateSet(index, { feeling: e.target.value })}
                            className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 focus:outline-none focus:border-primary/50"
                            placeholder="例: かなり重い / 余裕あり"
                          />
                        </label>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {error && (
                <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 whitespace-pre-line">
                  {error}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  onClick={onClose}
                  className="sm:flex-1 py-3 rounded-2xl bg-white/5 border border-white/10 font-bold text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                >
                  キャンセル
                </button>
                <button
                  onClick={save}
                  disabled={saving || sets.length === 0}
                  className="sm:flex-1 py-3 rounded-2xl bg-primary text-black font-black hover:scale-[1.01] active:scale-[0.99] transition-all disabled:opacity-40 disabled:pointer-events-none flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
                  保存
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {showExerciseSelector && (
        <div onClick={e => e.stopPropagation()}>
          <ExerciseSelectorModal
            onClose={() => setShowExerciseSelector(false)}
            onSelect={addExercise}
          />
        </div>
      )}
    </div>
  );
}

export function CalendarPlanEditor({
  date,
  onClose,
  onSaved,
}: {
  date: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  useBodyScrollLock();
  const [plan, setPlan] = useState<CalendarPlan | null>(null);
  const [title, setTitle] = useState("筋トレ");
  const [target, setTarget] = useState("筋トレ");
  const [duration, setDuration] = useState("45");
  const [coachNote, setCoachNote] = useState("");
  const [exercises, setExercises] = useState<PlanExerciseDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [showExerciseSelector, setShowExerciseSelector] = useState(false);
  const fieldID = React.useId();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 日付変更時は取得前に読み込み表示へ戻す。
    setLoading(true);
    setError("");
    apiFetch<CalendarPlan>(`/api/workout-plans/${date}`)
      .then((data: CalendarPlan) => {
        setPlan(data);
        setTitle(data.plan?.workout_title || "筋トレ");
        setTarget(data.plan?.target || data.plan?.workout_title || "筋トレ");
        setDuration(numberToInput(data.plan?.estimated_duration_min || 45));
        setCoachNote(data.plan?.coach_note || "");
        setExercises(Array.isArray(data.plan?.exercises) ? data.plan.exercises.map(toPlanExerciseDraft) : []);
      })
      .catch(err => {
        console.error(err);
        setError(apiErrorMessage(err, "予定の取得に失敗しました。月間プランがない月かもしれません。"));
      })
      .finally(() => setLoading(false));
  }, [date]);

  const addExercise = (exercise: { id: string; name: string }) => {
    setExercises(prev => [
      ...prev,
      {
        exercise_id: exercise.id,
        name: exercise.name,
        planned_sets: "3",
        target_weight: "",
        target_reps: "10",
      },
    ]);
    setShowExerciseSelector(false);
  };

  const updateExercise = (index: number, patch: Partial<PlanExerciseDraft>) => {
    setExercises(prev => prev.map((exercise, i) => i === index ? { ...exercise, ...patch } : exercise));
    setFieldErrors(prev => Object.keys(patch).reduce((next, field) => withoutFieldError(next, fieldKey(index, field)), prev));
  };

  const updateDuration = (value: string) => {
    setDuration(value);
    setFieldErrors(prev => withoutFieldError(prev, "duration"));
  };

  const removeExercise = (index: number) => {
    setExercises(prev => prev.filter((_, i) => i !== index));
    // 種目ごとのエラーは位置がずれるため消し、目安分のエラーだけ残す。
    setFieldErrors((prev): FieldErrors => (prev.duration ? { duration: prev.duration } : {}));
  };

  const save = async () => {
    if (saving) return;
    const validated = validatePlanDraft(duration, exercises);
    setFieldErrors(validated.errors);
    if (Object.keys(validated.errors).length > 0) {
      setError("入力内容を確認してください。空欄の数値は保存できません。");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await apiFetch<CalendarPlan>(`/api/workout-plans/${date}`, {
        method: "PUT",
        body: JSON.stringify({
          workout_title: title,
          target,
          estimated_duration_min: validated.estimatedDurationMin,
          coach_note: coachNote,
          exercises: validated.exercises,
        }),
      });
      onSaved();
    } catch (err) {
      console.error(err);
      setError(apiErrorMessage(err, "保存時に通信エラーが発生しました。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-md p-4 flex items-center justify-center overflow-hidden overscroll-none" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[90vh] overflow-hidden rounded-[28px] border border-white/10 bg-[#111] shadow-2xl text-white" onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-white/10 flex items-start justify-between gap-4 bg-[#171717]">
          <div>
            <div className="text-xs font-black text-primary mb-1">{date}</div>
            <h2 className="text-xl font-black tracking-tight">予定を編集</h2>
            {plan?.status === "draft" && <p className="text-xs text-white/40 mt-1">月間プランから作った未保存の予定です。</p>}
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-white/50 hover:text-white hover:bg-white/10 transition-colors" aria-label="閉じる">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 md:p-6 overflow-y-auto max-h-[calc(90vh-88px)] space-y-5">
          {loading ? (
            <div className="py-16 flex justify-center text-primary">
              <Loader2 className="w-7 h-7 animate-spin" />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_120px] gap-3">
                <label className="space-y-2">
                  <span className="text-[10px] font-black text-white/40">タイトル</span>
                  <input
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 focus:outline-none focus:border-primary/50"
                    placeholder="例: 胸の日"
                  />
                </label>
                <label className="space-y-2">
                  <span className="text-[10px] font-black text-white/40">狙い</span>
                  <input
                    value={target}
                    onChange={e => setTarget(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 focus:outline-none focus:border-primary/50"
                    placeholder="例: 胸・肩"
                  />
                </label>
                <div className="space-y-2">
                  <label htmlFor={`${fieldID}-duration`} className="block text-[10px] font-black text-white/40">目安分</label>
                  <NumericInput
                    id={`${fieldID}-duration`}
                    kind="integer"
                    value={duration}
                    onValueChange={updateDuration}
                    onEnter={() => void save()}
                    error={fieldErrors.duration}
                    className={`w-full bg-black/40 border rounded-2xl px-4 py-3 focus:outline-none ${fieldErrors.duration ? "border-red-400/70 focus:border-red-300" : "border-white/10 focus:border-primary/50"}`}
                  />
                </div>
              </div>

              <label className="space-y-2 block">
                <span className="text-[10px] font-black text-white/40">メモ</span>
                <textarea
                  value={coachNote}
                  onChange={e => setCoachNote(e.target.value)}
                  rows={2}
                  className="w-full bg-black/40 border border-white/10 rounded-2xl px-4 py-3 focus:outline-none focus:border-primary/50 resize-none"
                  placeholder="当日の自分へのメモ"
                />
              </label>

              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold">予定種目</h3>
                  <p className="text-xs text-white/40">未来の日付では、当日やる予定を調整します。</p>
                </div>
                <button
                  onClick={() => setShowExerciseSelector(true)}
                  className="px-4 py-2 rounded-xl bg-primary text-black text-sm font-black hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" /> 種目
                </button>
              </div>

              {exercises.length === 0 ? (
                <button
                  onClick={() => setShowExerciseSelector(true)}
                  className="w-full min-h-40 rounded-3xl border border-dashed border-white/15 bg-white/[0.03] text-white/50 hover:text-white hover:border-primary/40 transition-colors flex flex-col items-center justify-center gap-3"
                >
                  <Dumbbell className="w-8 h-8 text-primary" />
                  種目を追加して予定を作成
                </button>
              ) : (
                <div className="space-y-3">
                  {exercises.map((exercise, index) => (
                    <div key={`${exercise.exercise_id}-${index}`} className="rounded-2xl border border-white/10 bg-black/30 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <div className="text-[10px] font-black text-primary">{index + 1}種目目</div>
                          <div className="font-bold">{exercise.name || exercise.exercise_id}</div>
                        </div>
                        <button
                          onClick={() => removeExercise(index)}
                          className="p-2 rounded-xl text-white/40 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                          aria-label="予定種目を削除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-3">
                        <div className="space-y-1">
                          <label htmlFor={`${fieldID}-${index}-planned_sets`} className="text-[10px] font-black text-white/40">セット</label>
                          <NumericInput
                            id={`${fieldID}-${index}-planned_sets`}
                            kind="integer"
                            value={exercise.planned_sets}
                            onValueChange={value => updateExercise(index, { planned_sets: value })}
                            onEnter={() => void save()}
                            error={fieldErrors[fieldKey(index, "planned_sets")]}
                            className={numericFieldClass(Boolean(fieldErrors[fieldKey(index, "planned_sets")]))}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor={`${fieldID}-${index}-target_weight`} className="text-[10px] font-black text-white/40">重量 kg</label>
                          <NumericInput
                            id={`${fieldID}-${index}-target_weight`}
                            kind="decimal"
                            value={exercise.target_weight}
                            onValueChange={value => updateExercise(index, { target_weight: value })}
                            onEnter={() => void save()}
                            error={fieldErrors[fieldKey(index, "target_weight")]}
                            placeholder="0"
                            className={numericFieldClass(Boolean(fieldErrors[fieldKey(index, "target_weight")]))}
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor={`${fieldID}-${index}-target_reps`} className="text-[10px] font-black text-white/40">回数</label>
                          <NumericInput
                            id={`${fieldID}-${index}-target_reps`}
                            kind="integer"
                            value={exercise.target_reps}
                            onValueChange={value => updateExercise(index, { target_reps: value })}
                            onEnter={() => void save()}
                            error={fieldErrors[fieldKey(index, "target_reps")]}
                            className={numericFieldClass(Boolean(fieldErrors[fieldKey(index, "target_reps")]))}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {error && (
                <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200 whitespace-pre-line">
                  {error}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  onClick={onClose}
                  className="sm:flex-1 py-3 rounded-2xl bg-white/5 border border-white/10 font-bold text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                >
                  キャンセル
                </button>
                <button
                  onClick={save}
                  disabled={saving || exercises.length === 0}
                  className="sm:flex-1 py-3 rounded-2xl bg-primary text-black font-black hover:scale-[1.01] active:scale-[0.99] transition-all disabled:opacity-40 disabled:pointer-events-none flex items-center justify-center gap-2"
                >
                  {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
                  予定を保存
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      {showExerciseSelector && (
        <div onClick={e => e.stopPropagation()}>
          <ExerciseSelectorModal
            onClose={() => setShowExerciseSelector(false)}
            onSelect={addExercise}
          />
        </div>
      )}
    </div>
  );
}
