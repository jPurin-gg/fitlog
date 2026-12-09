package planning

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/jPurin-gg/myfitlog-backend/internal/ai"
	"github.com/jPurin-gg/myfitlog-backend/internal/apperr"
	"github.com/jPurin-gg/myfitlog-backend/internal/clock"
	"github.com/jPurin-gg/myfitlog-backend/internal/profile"
	"github.com/jPurin-gg/myfitlog-backend/internal/requestctx"
)

func TestSaveMonthlyPreservesWeekdayRoutinePairs(t *testing.T) {
	legs := DayRoutine{DayName: "脚の日", Target: "脚", ExampleExercises: []string{"スクワット"}, ExerciseIDs: []string{"squat"}}
	chest := DayRoutine{DayName: "胸の日", Target: "胸", ExampleExercises: []string{"ベンチプレス"}, ExerciseIDs: []string{"bench"}}
	fullBody := DayRoutine{DayName: "全身の日", Target: "全身", ExampleExercises: []string{"スクワット", "ベンチプレス"}, ExerciseIDs: []string{"squat", "bench"}}
	tests := []struct {
		name         string
		days         []int
		routines     []DayRoutine
		wantDays     []int
		wantRoutines []DayRoutine
	}{
		{name: "unsorted weekdays", days: []int{5, 1}, routines: []DayRoutine{legs, chest}, wantDays: []int{1, 5}, wantRoutines: []DayRoutine{chest, legs}},
		{name: "already sorted weekdays", days: []int{1, 5}, routines: []DayRoutine{chest, legs}, wantDays: []int{1, 5}, wantRoutines: []DayRoutine{chest, legs}},
		{name: "Sunday sorts before Monday", days: []int{5, 0, 1}, routines: []DayRoutine{legs, fullBody, chest}, wantDays: []int{0, 1, 5}, wantRoutines: []DayRoutine{fullBody, chest, legs}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
			repository := &monthlyRoutineRepository{newStartDailyRepository(now)}
			service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
			input := MonthlyPlanInput{PlanName: "週のプラン", RecommendedDays: test.days, WeeklyRoutine: test.routines}
			before, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}

			result, err := service.SaveMonthly(context.Background(), 1, "2026-08", input)
			if err != nil {
				t.Fatalf("SaveMonthly() error = %v", err)
			}
			after, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(before, after) {
				t.Fatalf("SaveMonthly() changed input: before = %s; after = %s", before, after)
			}
			assertMonthlyWeekdayRoutines(t, service, repository, result, test.wantDays, test.wantRoutines)
		})
	}
}

func TestSaveMonthlyRejectsAmbiguousWeekdays(t *testing.T) {
	routine := DayRoutine{DayName: "胸の日", Target: "胸", ExampleExercises: []string{"ベンチプレス"}, ExerciseIDs: []string{"bench"}}
	tests := []struct {
		name         string
		days         []int
		routineCount int
	}{
		{name: "duplicate weekday", days: []int{1, 1}, routineCount: 2},
		{name: "duplicate weekday with fewer routines", days: []int{1, 1}, routineCount: 1},
		{name: "negative weekday", days: []int{-1}, routineCount: 1},
		{name: "weekday above six", days: []int{7}, routineCount: 1},
		{name: "invalid weekday with fewer routines", days: []int{7, 1}, routineCount: 1},
		{name: "more weekdays than routines", days: []int{1, 5}, routineCount: 1},
		{name: "more routines than weekdays", days: []int{1}, routineCount: 2},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
			repository := newStartDailyRepository(now)
			service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
			routines := make([]DayRoutine, test.routineCount)
			for index := range routines {
				routines[index] = routine
			}
			_, err := service.SaveMonthly(context.Background(), 1, "2026-08", MonthlyPlanInput{PlanName: "週のプラン", RecommendedDays: test.days, WeeklyRoutine: routines})
			if err == nil || apperr.As(err).Status != 400 || apperr.As(err).Code != apperr.CodeValidation {
				t.Fatalf("SaveMonthly() error = %#v, want validation error", err)
			}
			if repository.saveMonthlyCalls != 0 {
				t.Fatalf("SaveMonthly() stored invalid input %d times", repository.saveMonthlyCalls)
			}
		})
	}
}

func TestGenerateMonthlyPreservesWeekdayRoutinePairs(t *testing.T) {
	legs := DayRoutine{DayName: "脚の日", Target: "脚", ExampleExercises: []string{"スクワット"}, ExerciseIDs: []string{"squat"}}
	chest := DayRoutine{DayName: "胸の日", Target: "胸", ExampleExercises: []string{"ベンチプレス"}, ExerciseIDs: []string{"bench"}}
	encoded, err := json.Marshal(MonthlyPlan{
		PlanName: "週のプラン", Description: "説明", Rationale: "理由",
		RecommendedDays: []int{5, 1}, WeeklyRoutine: []DayRoutine{legs, chest},
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := &monthlyRoutineRepository{newStartDailyRepository(now)}
	repository.candidates = []Candidate{
		{ID: "bench", Name: "ベンチプレス", PrimaryMuscles: []string{"胸"}},
		{ID: "squat", Name: "スクワット", PrimaryMuscles: []string{"脚"}},
	}
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) { return string(encoded), nil }}
	service := NewService(repository, stubPlanningPreferences{}, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.GenerateMonthly(context.Background(), 1, "2026-08", GenerateMonthlyInput{Frequency: "週2回"})
	if err != nil {
		t.Fatalf("GenerateMonthly() error = %v", err)
	}
	assertMonthlyWeekdayRoutines(t, service, repository, result, []int{1, 5}, []DayRoutine{chest, legs})
}

type monthlyRoutineRepository struct{ *startDailyRepository }

func (r *monthlyRoutineRepository) Monthly(context.Context, int, string) (MonthlyPlan, error) {
	return r.savedMonthly, nil
}

func (*monthlyRoutineRepository) ResolveExercise(_ context.Context, _ int, exerciseID, _ string) (ExerciseStats, string, error) {
	names := map[string]string{"bench": "ベンチプレス", "squat": "スクワット"}
	name, exists := names[exerciseID]
	if !exists {
		return ExerciseStats{}, "", ErrExerciseNotFound
	}
	return ExerciseStats{Name: name, TargetSets: 3, TargetWeight: 40, TargetReps: 10}, exerciseID, nil
}

func assertMonthlyWeekdayRoutines(t *testing.T, service *Service, repository *monthlyRoutineRepository, result MonthlyPlan, wantDays []int, wantRoutines []DayRoutine) {
	t.Helper()
	if repository.saveMonthlyCalls != 1 {
		t.Fatalf("SaveMonthly() calls = %d, want 1", repository.saveMonthlyCalls)
	}
	monthly, err := service.Monthly(context.Background(), 1, "2026-08")
	if err != nil {
		t.Fatalf("Monthly() error = %v", err)
	}
	for name, plan := range map[string]MonthlyPlan{"returned": result, "stored": repository.savedMonthly, "reloaded": monthly} {
		if !slices.Equal(plan.RecommendedDays, wantDays) || !reflect.DeepEqual(plan.WeeklyRoutine, wantRoutines) {
			t.Errorf("%s monthly schedule = %v, %#v; want %v, %#v", name, plan.RecommendedDays, plan.WeeklyRoutine, wantDays, wantRoutines)
		}
	}
	dates := map[int]string{0: "2026-08-23", 1: "2026-08-24", 5: "2026-08-28"}
	for index, weekday := range wantDays {
		daily, err := service.Daily(context.Background(), 1, dates[weekday])
		if err != nil {
			t.Fatalf("Daily(%s) error = %v", dates[weekday], err)
		}
		want := wantRoutines[index]
		if daily.Status != "draft" || daily.Plan.Target != want.Target || daily.Plan.WorkoutTitle != want.Target {
			t.Errorf("Daily(%s) = %#v, want draft for %q", dates[weekday], daily, want.Target)
		}
		ids := make([]string, len(daily.Plan.Exercises))
		for index, exercise := range daily.Plan.Exercises {
			ids[index] = exercise.ExerciseID
		}
		if !slices.Equal(ids, want.ExerciseIDs) {
			t.Errorf("Daily(%s) exercise IDs = %v, want %v", dates[weekday], ids, want.ExerciseIDs)
		}
	}
}

func TestGenerateMonthlyLogsFinalFeatureOutcome(t *testing.T) {
	validPlan := MonthlyPlan{
		PlanName:        "週1回プラン",
		Frequency:       "週1回",
		Description:     "無理なく継続するプランです。",
		Rationale:       "初心者向けに負荷を調整します。",
		RecommendedDays: []int{1},
		WeeklyRoutine: []DayRoutine{{
			DayName: "月曜日", Target: "胸", ExampleExercises: []string{"AI name"}, ExerciseIDs: []string{"bench"},
		}},
	}
	validJSON, err := json.Marshal(validPlan)
	if err != nil {
		t.Fatal(err)
	}
	unknownPlan := validPlan
	unknownPlan.WeeklyRoutine = []DayRoutine{{
		DayName: "月曜日", Target: "胸", ExampleExercises: []string{"AI name"}, ExerciseIDs: []string{"unknown"},
	}}
	unknownJSON, err := json.Marshal(unknownPlan)
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name           string
		completion     string
		completionErr  error
		saveMonthlyErr error
		wantOutcome    string
		wantStatus     int
	}{
		{name: "applied", completion: string(validJSON), wantOutcome: "applied"},
		{name: "provider error", completionErr: errors.New("provider unavailable"), wantOutcome: "provider_error", wantStatus: 502},
		{name: "invalid output", completion: "not-json", wantOutcome: "invalid_output", wantStatus: 502},
		{name: "unknown exercise id", completion: string(unknownJSON), wantOutcome: "invalid_output", wantStatus: 502},
		{name: "storage error", completion: string(validJSON), saveMonthlyErr: errors.New("database unavailable"), wantOutcome: "storage_error", wantStatus: 500},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var output bytes.Buffer
			logger := slog.New(slog.NewJSONHandler(&output, nil))
			now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
			repository := newStartDailyRepository(now)
			repository.candidates = []Candidate{{ID: "bench", Name: "ベンチプレス", Equipment: "バーベル", PrimaryMuscles: []string{"胸"}}}
			repository.saveMonthlyErr = test.saveMonthlyErr
			aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
				return test.completion, test.completionErr
			}}
			service := NewService(repository, stubPlanningPreferences{}, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second).WithLogger(logger)
			ctx := requestctx.WithRequestID(context.Background(), "planning-request")

			_, err := service.GenerateMonthly(ctx, 1, "2026-08", GenerateMonthlyInput{Frequency: "週1回"})
			if test.wantStatus == 0 && err != nil {
				t.Fatalf("GenerateMonthly() error = %v", err)
			}
			if test.wantStatus != 0 && (err == nil || apperr.As(err).Status != test.wantStatus) {
				t.Fatalf("GenerateMonthly() error = %#v, want status %d", apperr.As(err), test.wantStatus)
			}

			record := decodePlanningFeatureLog(t, output.Bytes())
			if record["request_id"] != "planning-request" || record["task"] != string(ai.TaskMonthlyPlan) || record["outcome"] != test.wantOutcome {
				t.Fatalf("feature log = %#v", record)
			}
		})
	}
}

func TestGenerateMonthlySanitizesAppliedPlan(t *testing.T) {
	aiPlan := MonthlyPlan{
		PlanName:        "週1回プラン",
		Description:     "無理なく継続するプランです。",
		Rationale:       "初心者向けに負荷を調整します。",
		RecommendedDays: []int{1},
		WeeklyRoutine: []DayRoutine{{
			DayName: "月曜日", Target: "胸", ExampleExercises: []string{"AI name"}, ExerciseIDs: []string{"bench"},
		}},
	}
	encoded, err := json.Marshal(aiPlan)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.candidates = []Candidate{{ID: "bench", Name: "ベンチプレス", Equipment: "バーベル", PrimaryMuscles: []string{"胸"}}}
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
		return string(encoded), nil
	}}
	service := NewService(repository, stubPlanningPreferences{}, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.GenerateMonthly(context.Background(), 1, "2026-08", GenerateMonthlyInput{Frequency: "週1回", RestDays: []int{1}})
	if err != nil {
		t.Fatalf("GenerateMonthly() error = %v", err)
	}
	if result.PlanMonth != "2026-08" || result.Frequency != "週1回" {
		t.Fatalf("GenerateMonthly() = %#v", result)
	}
	if got := result.WeeklyRoutine[0].ExampleExercises[0]; got != "ベンチプレス" {
		t.Fatalf("example_exercises[0] = %q, want dictionary name", got)
	}
	if !slices.Equal(result.RecommendedDays, []int{2}) || !slices.Equal(result.RestDays, []int{1}) {
		t.Fatalf("recommended_days = %v; rest_days = %v", result.RecommendedDays, result.RestDays)
	}
	if result.Rationale != "初心者向けに負荷を調整します。 月曜は休息日として避けて、実施曜日を調整しました。" {
		t.Fatalf("rationale = %q", result.Rationale)
	}
	if repository.saveMonthlyCalls != 1 || !reflect.DeepEqual(repository.savedMonthly, result) {
		t.Fatalf("SaveMonthly() plan = %#v; calls = %d; returned = %#v", repository.savedMonthly, repository.saveMonthlyCalls, result)
	}
}

func decodePlanningFeatureLog(t *testing.T, data []byte) map[string]any {
	t.Helper()
	var record map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(data), &record); err != nil {
		t.Fatalf("decode feature log: %v; output = %q", err, string(data))
	}
	return record
}

func TestStartDailyAppliesAIRefinement(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	refined := repository.basePlan()
	refined.WorkoutTitle = "AI調整済み"
	refined.CoachNote = "体調に合わせたメニューです。"
	encoded, err := json.Marshal(refined)
	if err != nil {
		t.Fatal(err)
	}
	aiClient := &stubPlanningAI{complete: func(_ context.Context, request ai.Request) (string, error) {
		if request.Task != ai.TaskWorkoutPlan {
			t.Fatalf("AI task = %q", request.Task)
		}
		return string(encoded), nil
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.AIStatus != AIStatusApplied {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.savedPlan.WorkoutTitle != "AI調整済み" || repository.saveCalls != 1 {
		t.Fatalf("saved plan = %#v; calls = %d", repository.savedPlan, repository.saveCalls)
	}
}

func TestStartDailySanitizesAIRefinement(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	base := newStartDailyRepository(now).basePlan()
	with := func(mutate func(*WorkoutPlan)) WorkoutPlan {
		plan := newStartDailyRepository(now).basePlan()
		mutate(&plan)
		return plan
	}
	tests := []struct {
		name       string
		response   WorkoutPlan
		wantStatus string
		wantSaved  WorkoutPlan
	}{
		{
			name: "exercise count mismatch falls back",
			response: with(func(plan *WorkoutPlan) {
				plan.Exercises = append(plan.Exercises, PlanExercise{ExerciseID: "squat", Name: "スクワット", PlannedSets: 3, TargetWeight: 60, TargetReps: 8})
			}),
			wantStatus: AIStatusFallback,
			wantSaved:  base,
		},
		{
			name:       "empty workout title falls back",
			response:   with(func(plan *WorkoutPlan) { plan.WorkoutTitle = "" }),
			wantStatus: AIStatusFallback,
			wantSaved:  base,
		},
		{
			name:       "planned sets zero uses base",
			response:   with(func(plan *WorkoutPlan) { plan.Exercises[0].PlannedSets = 0 }),
			wantStatus: AIStatusApplied,
			wantSaved:  base,
		},
		{
			name:       "planned sets above six are clamped",
			response:   with(func(plan *WorkoutPlan) { plan.Exercises[0].PlannedSets = 10 }),
			wantStatus: AIStatusApplied,
			wantSaved:  with(func(plan *WorkoutPlan) { plan.Exercises[0].PlannedSets = 6 }),
		},
		{
			name:       "target weight zero uses base",
			response:   with(func(plan *WorkoutPlan) { plan.Exercises[0].TargetWeight = 0 }),
			wantStatus: AIStatusApplied,
			wantSaved:  base,
		},
		{
			name:       "negative target weight uses base",
			response:   with(func(plan *WorkoutPlan) { plan.Exercises[0].TargetWeight = -5 }),
			wantStatus: AIStatusApplied,
			wantSaved:  base,
		},
		{
			name:       "target reps zero uses base",
			response:   with(func(plan *WorkoutPlan) { plan.Exercises[0].TargetReps = 0 }),
			wantStatus: AIStatusApplied,
			wantSaved:  base,
		},
		{
			name: "unknown exercise ID falls back",
			response: with(func(plan *WorkoutPlan) {
				plan.Exercises[0].ExerciseID, plan.Exercises[0].Name, plan.Exercises[0].LastMaxWeight = "squat", "スクワット", 999
			}),
			wantStatus: AIStatusFallback,
			wantSaved:  base,
		},
		{
			name: "exercise metadata uses base",
			response: with(func(plan *WorkoutPlan) {
				plan.Exercises[0].Name, plan.Exercises[0].LastMaxWeight = "スクワット", 999
			}),
			wantStatus: AIStatusApplied,
			wantSaved:  base,
		},
		{
			name:       "coach note and title are applied",
			response:   with(func(plan *WorkoutPlan) { plan.WorkoutTitle, plan.CoachNote = "AIタイトル", "AIメモ" }),
			wantStatus: AIStatusApplied,
			wantSaved:  with(func(plan *WorkoutPlan) { plan.WorkoutTitle, plan.CoachNote = "AIタイトル", "AIメモ" }),
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			encoded, err := json.Marshal(test.response)
			if err != nil {
				t.Fatal(err)
			}
			repository := newStartDailyRepository(now)
			aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
				return string(encoded), nil
			}}
			service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

			result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
			if err != nil || result.AIStatus != test.wantStatus {
				t.Fatalf("StartDaily() = %#v, %v; want ai_status %q", result, err, test.wantStatus)
			}
			if repository.saveCalls != 1 || !reflect.DeepEqual(repository.savedPlan, test.wantSaved) {
				t.Fatalf("saved plan = %#v; calls = %d; want %#v", repository.savedPlan, repository.saveCalls, test.wantSaved)
			}
		})
	}
}

func TestStartDailyMatchesAIRefinementByExerciseID(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	exercises := []PlanExercise{
		{ExerciseID: "bench", Name: "ベンチプレス", PlannedSets: 3, TargetWeight: 40, TargetReps: 10, LastMaxWeight: 50},
		{ExerciseID: "squat", Name: "スクワット", PlannedSets: 4, TargetWeight: 100, TargetReps: 8, LastMaxWeight: 120},
	}
	bench := PlanExercise{ExerciseID: "bench", Name: "AIのベンチ", PlannedSets: 2, TargetWeight: 45, TargetReps: 12, LastMaxWeight: 999}
	squat := PlanExercise{ExerciseID: "squat", Name: "AIのスクワット", PlannedSets: 5, TargetWeight: 110, TargetReps: 6, LastMaxWeight: 999}
	invalidSquat := squat
	invalidSquat.PlannedSets, invalidSquat.TargetWeight, invalidSquat.TargetReps = 0, 0, 0
	tooManySets := bench
	tooManySets.PlannedSets = 10
	unknown := squat
	unknown.ExerciseID = "unknown"
	missingID := squat
	missingID.ExerciseID = ""
	duplicate := squat
	duplicate.ExerciseID = bench.ExerciseID

	tests := []struct {
		name       string
		response   []PlanExercise
		wantStatus string
		want       []PlanExercise
	}{
		{
			name: "same order applies values by ID", response: []PlanExercise{bench, squat}, wantStatus: AIStatusApplied,
			want: []PlanExercise{
				{ExerciseID: "bench", Name: "ベンチプレス", PlannedSets: 2, TargetWeight: 45, TargetReps: 12, LastMaxWeight: 50},
				{ExerciseID: "squat", Name: "スクワット", PlannedSets: 5, TargetWeight: 110, TargetReps: 6, LastMaxWeight: 120},
			},
		},
		{
			name: "reversed order applies values by ID", response: []PlanExercise{squat, bench}, wantStatus: AIStatusApplied,
			want: []PlanExercise{
				{ExerciseID: "bench", Name: "ベンチプレス", PlannedSets: 2, TargetWeight: 45, TargetReps: 12, LastMaxWeight: 50},
				{ExerciseID: "squat", Name: "スクワット", PlannedSets: 5, TargetWeight: 110, TargetReps: 6, LastMaxWeight: 120},
			},
		},
		{
			name: "reversed order sanitizes values against matching base", response: []PlanExercise{invalidSquat, tooManySets}, wantStatus: AIStatusApplied,
			want: []PlanExercise{
				{ExerciseID: "bench", Name: "ベンチプレス", PlannedSets: 6, TargetWeight: 45, TargetReps: 12, LastMaxWeight: 50},
				exercises[1],
			},
		},
		{name: "unknown ID falls back", response: []PlanExercise{bench, unknown}, wantStatus: AIStatusFallback},
		{name: "missing exercise falls back", response: []PlanExercise{bench}, wantStatus: AIStatusFallback},
		{name: "empty ID falls back", response: []PlanExercise{bench, missingID}, wantStatus: AIStatusFallback},
		{name: "duplicate ID falls back", response: []PlanExercise{bench, duplicate}, wantStatus: AIStatusFallback},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			repository := newStartDailyRepository(now)
			repository.exercises = exercises
			base := repository.basePlan()
			response := base
			response.WorkoutTitle, response.CoachNote = "AIタイトル", "AIメモ"
			response.Exercises = test.response
			encoded, err := json.Marshal(response)
			if err != nil {
				t.Fatal(err)
			}
			aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
				return string(encoded), nil
			}}
			service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)
			result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
			if err != nil || result.AIStatus != test.wantStatus || result.WorkoutID == 0 {
				t.Fatalf("StartDaily() = %#v, %v; want ai_status %q and a started workout", result, err, test.wantStatus)
			}
			want := base
			if test.wantStatus == AIStatusApplied {
				want.WorkoutTitle, want.CoachNote, want.Exercises = response.WorkoutTitle, response.CoachNote, test.want
			}
			if aiClient.calls != 1 || repository.saveCalls != 1 || repository.saveContextErr != nil {
				t.Fatalf("AI calls = %d; save calls = %d; context error = %v", aiClient.calls, repository.saveCalls, repository.saveContextErr)
			}
			if !reflect.DeepEqual(repository.savedPlan, want) || !reflect.DeepEqual(result.Plan, want) {
				t.Fatalf("saved plan = %#v; returned plan = %#v; want %#v", repository.savedPlan, result.Plan, want)
			}
		})
	}
}

func TestStartDailyFallsBackToBasePlanWhenAIFails(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
		return "", errors.New("AI unavailable")
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.AIStatus != AIStatusFallback {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.savedPlan.WorkoutTitle != repository.basePlan().WorkoutTitle || repository.saveCalls != 1 {
		t.Fatalf("saved plan = %#v; calls = %d", repository.savedPlan, repository.saveCalls)
	}
	if repository.saveContextErr != nil {
		t.Fatalf("SaveDaily() context error = %v; parent context must remain usable", repository.saveContextErr)
	}
}

func TestStartDailyFallsBackAfterOptionalAITimeout(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	aiClient := &stubPlanningAI{complete: func(ctx context.Context, _ ai.Request) (string, error) {
		<-ctx.Done()
		return "", ctx.Err()
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Millisecond)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.AIStatus != AIStatusFallback {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.saveCalls != 1 || repository.saveContextErr != nil {
		t.Fatalf("SaveDaily() calls = %d; context error = %v", repository.saveCalls, repository.saveContextErr)
	}
}

func TestStartDailyFallsBackWhenAIResponseIsInvalid(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
		return "not-json", nil
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.AIStatus != AIStatusFallback {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.saveCalls != 1 || repository.savedPlan.WorkoutTitle != repository.basePlan().WorkoutTitle {
		t.Fatalf("saved plan = %#v; calls = %d", repository.savedPlan, repository.saveCalls)
	}
}

func TestStartDailySkipsAIWhenExplicitlyDisabled(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	// A nil AI client proves the OFF path never requests the provider.
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
	enabled := false
	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{UseAI: &enabled})
	if err != nil || result.AIStatus != AIStatusNotRequested || result.WorkoutID == 0 {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.saveCalls != 1 || repository.savedPlan.WorkoutTitle != repository.basePlan().WorkoutTitle {
		t.Fatalf("saved plan = %#v; calls = %d", repository.savedPlan, repository.saveCalls)
	}
}

func TestStartDailyDoesNotRequestAIForStoredPlan(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.dailyErr = nil
	repository.dailyResult = PlanSession{ID: 7, PlanDate: now.Format("2006-01-02"), Status: "active", Plan: repository.basePlan()}
	repository.attachResult = repository.dailyResult
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
		t.Fatal("stored plans must not be refined again")
		return "", nil
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.AIStatus != AIStatusNotRequested {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if aiClient.calls != 0 || repository.saveCalls != 0 {
		t.Fatalf("AI calls = %d; SaveDaily() calls = %d", aiClient.calls, repository.saveCalls)
	}
}

func TestDailyAndSaveDailyMarkAINotRequested(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.dailyErr = nil
	repository.dailyResult = PlanSession{ID: 7, PlanDate: now.Format("2006-01-02"), Status: "active", Plan: repository.basePlan()}
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)

	daily, err := service.Daily(context.Background(), 1, now.Format("2006-01-02"))
	if err != nil || daily.AIStatus != AIStatusNotRequested {
		t.Fatalf("Daily() = %#v, %v", daily, err)
	}
	saved, err := service.SaveDaily(context.Background(), 1, now.Format("2006-01-02"), repository.basePlan())
	if err != nil || saved.AIStatus != AIStatusNotRequested {
		t.Fatalf("SaveDaily() = %#v, %v", saved, err)
	}
}

type startDailyRepository struct {
	monthlyErr        error
	monthlyCalls      int
	resolveErr        error
	createdByOther    bool
	now               time.Time
	dailyResult       PlanSession
	dailyErr          error
	candidates        []Candidate
	saveMonthlyErr    error
	savedMonthly      MonthlyPlan
	saveMonthlyCalls  int
	savedPlan         WorkoutPlan
	saveCalls         int
	saveContextErr    error
	attachResult      PlanSession
	resumed           bool
	resumeErr         error
	resumeCalls       int
	activeAfterResume bool
	monthlyResult     *MonthlyPlan
	dailyDates        []time.Time
	workoutResult     TodayWorkout
	workoutErr        error
	workoutDates      []time.Time
	exercises         []PlanExercise
}

func newStartDailyRepository(now time.Time) *startDailyRepository {
	return &startDailyRepository{now: now, dailyErr: ErrNotFound, workoutErr: ErrNotFound}
}

func (r *startDailyRepository) basePlan() WorkoutPlan {
	exercises := r.exercises
	if exercises == nil {
		exercises = []PlanExercise{{
			ExerciseID: "bench", Name: "ベンチプレス", PlannedSets: 3, TargetWeight: 40, TargetReps: 10, LastMaxWeight: 50,
		}}
	}
	return WorkoutPlan{
		WorkoutTitle:         "胸",
		Target:               "胸",
		EstimatedDurationMin: 30,
		CoachNote:            "月間プランの今日のメニューに、直近の重量と目標セット数を反映します。",
		Exercises:            exercises,
	}
}

func (r *startDailyRepository) Monthly(context.Context, int, string) (MonthlyPlan, error) {
	r.monthlyCalls++
	if r.monthlyErr != nil {
		return MonthlyPlan{}, r.monthlyErr
	}
	if r.monthlyResult != nil {
		return *r.monthlyResult, nil
	}
	routine := DayRoutine{DayName: "1日目", Target: "胸"}
	for _, exercise := range r.basePlan().Exercises {
		routine.ExampleExercises = append(routine.ExampleExercises, exercise.Name)
		routine.ExerciseIDs = append(routine.ExerciseIDs, exercise.ExerciseID)
	}
	return MonthlyPlan{
		RecommendedDays: []int{int(r.now.Weekday())},
		WeeklyRoutine:   []DayRoutine{routine},
	}, nil
}

func (*startDailyRepository) MonthlyList(context.Context, int) ([]MonthlyPlan, error) {
	return nil, nil
}

func (r *startDailyRepository) SaveMonthly(_ context.Context, _ int, _ string, plan MonthlyPlan) (MonthlyPlan, error) {
	r.saveMonthlyCalls++
	r.savedMonthly = plan
	return plan, r.saveMonthlyErr
}

func (r *startDailyRepository) Candidates(context.Context, int) ([]Candidate, error) {
	return r.candidates, nil
}

func (r *startDailyRepository) Daily(_ context.Context, _ int, date time.Time) (PlanSession, error) {
	r.dailyDates = append(r.dailyDates, date)
	return r.dailyResult, r.dailyErr
}

func (r *startDailyRepository) WorkoutOn(_ context.Context, _ int, date time.Time) (TodayWorkout, error) {
	r.workoutDates = append(r.workoutDates, date)
	return r.workoutResult, r.workoutErr
}

func (r *startDailyRepository) SaveDaily(ctx context.Context, _ int, date time.Time, plan WorkoutPlan) (PlanSession, error) {
	r.saveCalls++
	r.saveContextErr = ctx.Err()
	r.savedPlan = plan
	return PlanSession{ID: 7, PlanDate: date.Format("2006-01-02"), Status: "active", Plan: plan}, nil
}

func (r *startDailyRepository) AttachWorkout(context.Context, int, time.Time) (PlanSession, error) {
	if r.attachResult.ID != 0 {
		return r.attachResult, nil
	}
	return PlanSession{ID: 7, WorkoutID: 9, PlanDate: r.now.Format("2006-01-02"), Status: "active", Plan: r.savedPlan}, nil
}

func (r *startDailyRepository) CreateDailyIfMissing(ctx context.Context, userID int, date time.Time, plan WorkoutPlan) (bool, error) {
	if r.createdByOther {
		return false, nil
	}
	_, err := r.SaveDaily(ctx, userID, date, plan)
	return err == nil, err
}

func (r *startDailyRepository) ResumeDaily(context.Context, int, time.Time) (bool, error) {
	r.resumeCalls++
	if r.activeAfterResume {
		r.dailyErr = nil
	}
	return r.resumed, r.resumeErr
}

func TestStartDailyReusesPlanResumedByConcurrentStart(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.activeAfterResume = true
	repository.monthlyErr = ErrNotFound
	repository.attachResult = PlanSession{ID: 7, WorkoutID: 9, Status: "active", Plan: repository.basePlan()}
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.WorkoutID != 9 || result.AIStatus != AIStatusNotRequested {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.saveCalls != 0 || repository.monthlyCalls != 0 || repository.resumeCalls != 1 {
		t.Fatalf("SaveDaily calls=%d Monthly calls=%d ResumeDaily calls=%d", repository.saveCalls, repository.monthlyCalls, repository.resumeCalls)
	}
}

func TestStartDailyResumesPlanFinishedEarlierToday(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	exerciseID := "bench"
	for name, input := range map[string]StartDailyInput{"monthly": {}, "manual": {ExerciseID: &exerciseID}} {
		t.Run(name, func(t *testing.T) {
			repository := newStartDailyRepository(now)
			repository.resumed = true
			finished := PlanSession{ID: 7, WorkoutID: 9, PlanDate: now.Format("2006-01-02"), Status: "active", Plan: repository.basePlan()}
			repository.attachResult = finished
			aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
				t.Fatal("a resumed plan must not be refined again")
				return "", nil
			}}
			service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)

			result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), input)
			if err != nil || !result.Resumed || result.WorkoutID != 9 || result.AIStatus != AIStatusNotRequested || !reflect.DeepEqual(result.Plan, finished.Plan) {
				t.Fatalf("StartDaily() = %#v, %v", result, err)
			}
			if repository.resumeCalls != 1 || repository.saveCalls != 0 || repository.monthlyCalls != 0 || aiClient.calls != 0 {
				t.Fatalf("ResumeDaily() calls = %d; SaveDaily() calls = %d; Monthly() calls = %d; AI calls = %d", repository.resumeCalls, repository.saveCalls, repository.monthlyCalls, aiClient.calls)
			}
		})
	}
}

func TestStartDailyCreatesPlanWhenNothingWasFinishedToday(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
	enabled := false

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{UseAI: &enabled})
	if err != nil || result.Resumed || result.WorkoutID == 0 {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.resumeCalls != 1 || repository.saveCalls != 1 {
		t.Fatalf("ResumeDaily() calls = %d; SaveDaily() calls = %d", repository.resumeCalls, repository.saveCalls)
	}
}

func TestStartDailyDoesNotResumeWhilePlanIsActive(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.dailyErr = nil
	repository.resumed = true
	repository.attachResult = PlanSession{ID: 7, WorkoutID: 9, Plan: repository.basePlan()}
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)

	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.Resumed || result.WorkoutID != 9 {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.resumeCalls != 0 || repository.saveCalls != 0 {
		t.Fatalf("ResumeDaily() calls = %d; SaveDaily() calls = %d", repository.resumeCalls, repository.saveCalls)
	}
}

func TestStartDailyDoesNotCreatePlanWhenResumeFails(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.resumeErr = errors.New("database unavailable")
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
	enabled := false

	_, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{UseAI: &enabled})
	if err == nil || apperr.As(err).Status != 500 {
		t.Fatalf("StartDaily() error = %v, want an internal error", err)
	}
	if repository.saveCalls != 0 {
		t.Fatalf("SaveDaily() calls = %d after a failed resume", repository.saveCalls)
	}
}

func TestStartDailyPreservesPlanCommittedWhileAIWasRunning(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	manual := repository.basePlan()
	manual.WorkoutTitle = "手動で選んだプラン"
	aiClient := &stubPlanningAI{complete: func(context.Context, ai.Request) (string, error) {
		repository.createdByOther = true
		repository.attachResult = PlanSession{ID: 7, WorkoutID: 9, Plan: manual}
		late := repository.basePlan()
		late.WorkoutTitle = "遅れて返ったAIプラン"
		encoded, _ := json.Marshal(late)
		return string(encoded), nil
	}}
	service := NewService(repository, nil, aiClient, stubPlanningPrompts{}, clock.Fixed{Time: now}, time.Second)
	result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if err != nil || result.WorkoutID != 9 || result.Plan.WorkoutTitle != manual.WorkoutTitle || result.AIStatus != AIStatusNotRequested {
		t.Fatalf("StartDaily() = %#v, %v", result, err)
	}
	if repository.saveCalls != 0 {
		t.Fatalf("late request overwrote the plan %d times", repository.saveCalls)
	}
}

func (r *startDailyRepository) ResolveExercise(_ context.Context, _ int, id, name string) (ExerciseStats, string, error) {
	if r.resolveErr != nil {
		return ExerciseStats{}, "", r.resolveErr
	}
	for _, exercise := range r.basePlan().Exercises {
		if exercise.ExerciseID == id || (id == "" && exercise.Name == name) {
			return ExerciseStats{Name: exercise.Name, TargetSets: exercise.PlannedSets, TargetWeight: exercise.TargetWeight, TargetReps: exercise.TargetReps, MaxWeight: exercise.LastMaxWeight}, exercise.ExerciseID, nil
		}
	}
	return ExerciseStats{}, "", ErrExerciseNotFound
}

func TestManualStartNeverNeedsMonthlyPlanOrAI(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	for _, stored := range []bool{false, true} {
		t.Run(fmt.Sprint(stored), func(t *testing.T) {
			repository := newStartDailyRepository(now)
			repository.monthlyErr = ErrNotFound
			if stored {
				repository.dailyErr = nil
				repository.attachResult = PlanSession{ID: 7, WorkoutID: 9, Plan: repository.basePlan()}
			}
			service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
			exerciseID := "bench"
			result, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{ExerciseID: &exerciseID})
			if err != nil || result.WorkoutID == 0 || result.AIStatus != AIStatusNotRequested || repository.monthlyCalls != 0 {
				t.Fatalf("manual start = %#v, %v; monthly calls = %d", result, err, repository.monthlyCalls)
			}
			if stored && (repository.saveCalls != 0 || result.Plan.WorkoutTitle != "胸") {
				t.Fatal("existing plan replaced")
			}
			if !stored && result.Plan.WorkoutTitle != "フリーワークアウト" {
				t.Fatal("manual plan missing")
			}
		})
	}
}

func TestManualStartValidatesExercise(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	for _, exerciseID := range []string{"", "unknown"} {
		repository := newStartDailyRepository(now)
		repository.resolveErr = ErrExerciseNotFound
		service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
		_, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{ExerciseID: &exerciseID})
		if err == nil || repository.saveCalls != 0 {
			t.Fatal("invalid exercise was accepted")
		}
	}
}

func TestBasePlanDoesNotMaskStorageFailureAsMissingPlan(t *testing.T) {
	now := time.Date(2026, 8, 24, 10, 0, 0, 0, time.UTC)
	repository := newStartDailyRepository(now)
	repository.monthlyErr = errors.New("database unavailable")
	service := NewService(repository, nil, nil, nil, clock.Fixed{Time: now}, time.Second)
	_, err := service.StartDaily(context.Background(), 1, now.Format("2006-01-02"), StartDailyInput{})
	if apperr.As(err).Status != 500 {
		t.Fatalf("storage failure = %v", err)
	}
}

type stubPlanningAI struct {
	complete func(context.Context, ai.Request) (string, error)
	calls    int
}

func (c *stubPlanningAI) Complete(ctx context.Context, request ai.Request) (string, error) {
	c.calls++
	return c.complete(ctx, request)
}

type stubPlanningPrompts struct{}

func (stubPlanningPrompts) Pair(systemFilename, userFilename string, _ any) (string, string, error) {
	return systemFilename, userFilename, nil
}

type stubPlanningPreferences struct{}

func (stubPlanningPreferences) Get(context.Context, int) (profile.Preferences, error) {
	return profile.Preferences{}, nil
}
