package reporting

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jPurin-gg/myfitlog-backend/internal/apperr"
	"github.com/jPurin-gg/myfitlog-backend/internal/clock"
	"github.com/jPurin-gg/myfitlog-backend/internal/requestctx"
)

type Stat struct {
	Label string `json:"label"`
	Value string `json:"value"`
	Unit  string `json:"unit"`
	Trend string `json:"trend"`
}

type RecentWorkout struct {
	ID       int    `json:"id"`
	Title    string `json:"title"`
	Type     string `json:"type"`
	Duration string `json:"duration"`
	Calories string `json:"calories"`
	Time     string `json:"time"`
}

// WeekProgress compares this week's training days with saved daily plans.
// The week runs Monday to Sunday in the app timezone.
type WeekProgress struct {
	WeekStart    string `json:"week_start"`
	WorkoutCount int    `json:"workout_count"`
	PlannedCount int    `json:"planned_count"`
}

type Dashboard struct {
	Stats []Stat `json:"stats"`
	// ChartData holds set counts for the last 7 days, oldest first.
	// ChartDates holds the matching dates (YYYY-MM-DD, app timezone).
	ChartData      []int           `json:"chart_data"`
	ChartDates     []string        `json:"chart_dates"`
	ThisWeek       WeekProgress    `json:"this_week"`
	RecentWorkouts []RecentWorkout `json:"recent_workouts"`
}

type WorkoutRow struct {
	ID      int
	Started time.Time
	Ended   time.Time
	Notes   string
}

type WorkedOutDay struct {
	Date      int    `json:"date"`
	WorkoutID int    `json:"workout_id"`
	Type      string `json:"type"`
}

type PlannedDay struct {
	Date   int    `json:"date"`
	PlanID int    `json:"plan_id"`
	Target string `json:"target"`
}

type Calendar struct {
	WorkedOutDates []int          `json:"worked_out_dates"`
	WorkedOutDays  []WorkedOutDay `json:"worked_out_days"`
	PlannedDays    []PlannedDay   `json:"planned_days"`
}

type Repository interface {
	CloseStaleWorkouts(ctx context.Context, userID int, today time.Time) error
	SetCounts(ctx context.Context, userID int, start, end time.Time) (map[string]int, error)
	RecentWorkouts(ctx context.Context, userID int, limit int) ([]WorkoutRow, error)
	// WeekProgress counts days in [start, end) that have recorded sets, and
	// distinct dates with a saved daily plan in [startDate, endDate).
	WeekProgress(ctx context.Context, userID int, start, end time.Time) (workoutDays, plannedDays int, err error)
	Calendar(ctx context.Context, userID, year, month int, timezone string) (Calendar, error)
}

type Service struct {
	repository Repository
	clock      clock.Clock
	logger     *slog.Logger
}

func NewService(repository Repository, appClock clock.Clock) *Service {
	return &Service{repository: repository, clock: appClock}
}

func (s *Service) WithLogger(logger *slog.Logger) *Service {
	s.logger = logger
	return s
}

// closeStaleWorkouts tidies up records left open on earlier days before they
// are read. It is housekeeping: a failure is logged and the read continues, so
// one bad row cannot take the dashboard and the calendar down with it.
func (s *Service) closeStaleWorkouts(ctx context.Context, userID int, now time.Time) {
	err := s.repository.CloseStaleWorkouts(ctx, userID, now)
	if err == nil || s.logger == nil {
		return
	}
	// Database errors can contain record values; keep them out of request logs.
	s.logger.ErrorContext(ctx, "close stale workouts failed", "request_id", requestctx.RequestID(ctx))
}

func (s *Service) Dashboard(ctx context.Context, userID int) (Dashboard, error) {
	now := s.clock.Now()
	s.closeStaleWorkouts(ctx, userID, now)
	start := beginningOfDay(now).AddDate(0, 0, -6)
	end := beginningOfDay(now).AddDate(0, 0, 1)
	counts, err := s.repository.SetCounts(ctx, userID, start, end)
	if err != nil {
		return Dashboard{}, apperr.Internal(err)
	}
	chart := make([]int, 7)
	chartDates := make([]string, 7)
	for index := range chart {
		key := start.AddDate(0, 0, index).Format("2006-01-02")
		chart[index] = counts[key]
		chartDates[index] = key
	}
	weekStart := beginningOfWeek(now)
	workoutDays, plannedDays, err := s.repository.WeekProgress(ctx, userID, weekStart, weekStart.AddDate(0, 0, 7))
	if err != nil {
		return Dashboard{}, apperr.Internal(err)
	}
	rows, err := s.repository.RecentWorkouts(ctx, userID, 3)
	if err != nil {
		return Dashboard{}, apperr.Internal(err)
	}
	recent := make([]RecentWorkout, 0, len(rows))
	for _, row := range rows {
		duration := row.Ended.Sub(row.Started).Minutes()
		if duration < 1 {
			duration = 1
		}
		workoutType := DisplayWorkoutType(row.Notes)
		recent = append(recent, RecentWorkout{ID: row.ID, Title: workoutType + "の記録", Type: workoutType, Duration: fmt.Sprintf("%.0f分", duration), Calories: fmt.Sprintf("%.0f kcal", duration*5), Time: row.Started.In(now.Location()).Format("15:04")})
	}
	return Dashboard{
		Stats: []Stat{
			{Label: "消費カロリー", Value: "2,450", Unit: "kcal", Trend: "+12%"},
			{Label: "心拍数", Value: "72", Unit: "bpm", Trend: "-2%"},
			{Label: "活動時間", Value: "45", Unit: "分", Trend: "+5分"},
			{Label: "体重", Value: "68.5", Unit: "kg", Trend: "-0.5kg"},
		},
		ChartData: chart, ChartDates: chartDates, RecentWorkouts: recent,
		ThisWeek: WeekProgress{WeekStart: weekStart.Format("2006-01-02"), WorkoutCount: workoutDays, PlannedCount: plannedDays},
	}, nil
}

func (s *Service) Calendar(ctx context.Context, userID, year, month int) (Calendar, error) {
	now := s.clock.Now()
	if year == 0 {
		year = now.Year()
	}
	if month == 0 {
		month = int(now.Month())
	}
	if month < 1 || month > 12 || year < 2000 || year > 2200 {
		return Calendar{}, apperr.Validation("年月の指定が不正です。", nil)
	}
	s.closeStaleWorkouts(ctx, userID, now)
	calendar, err := s.repository.Calendar(ctx, userID, year, month, now.Location().String())
	if err != nil {
		return Calendar{}, apperr.Internal(err)
	}
	return calendar, nil
}

func beginningOfDay(value time.Time) time.Time {
	return time.Date(value.Year(), value.Month(), value.Day(), 0, 0, 0, 0, value.Location())
}

// beginningOfWeek returns Monday 00:00 of the week containing value.
func beginningOfWeek(value time.Time) time.Time {
	daysSinceMonday := (int(value.Weekday()) + 6) % 7
	return beginningOfDay(value).AddDate(0, 0, -daysSinceMonday)
}

func DisplayWorkoutType(value string) string {
	switch value {
	case "PPL法 (Push/Pull/Legs)":
		return "PPL法（押す・引く・脚）"
	case "Full Body":
		return "全身"
	case "Push (胸・肩・三頭)":
		return "押す日（胸・肩・三頭）"
	case "Pull (背中・二頭)":
		return "引く日（背中・二頭）"
	case "Legs (脚・腹)":
		return "脚の日（脚・腹）"
	default:
		if value == "" {
			return "ワークアウト"
		}
		return value
	}
}
