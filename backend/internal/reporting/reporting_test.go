package reporting

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jPurin-gg/myfitlog-backend/internal/apperr"
	"github.com/jPurin-gg/myfitlog-backend/internal/clock"
	"github.com/jPurin-gg/myfitlog-backend/internal/requestctx"
)

func TestReadsContinueWhenStaleWorkoutCleanupFails(t *testing.T) {
	now := time.Date(2026, 8, 25, 10, 0, 0, 0, time.UTC)
	for _, endpoint := range []string{"dashboard", "calendar"} {
		for _, cleanupFails := range []bool{false, true} {
			name := endpoint + "/cleanup succeeds"
			if cleanupFails {
				name = endpoint + "/cleanup fails"
			}
			t.Run(name, func(t *testing.T) {
				repository := &stubReportingRepository{now: now}
				if cleanupFails {
					repository.closeErr = errors.New("constraint violation containing private record values")
				}
				var logs bytes.Buffer
				service := NewService(repository, clock.Fixed{Time: now}).WithLogger(slog.New(slog.NewJSONHandler(&logs, nil)))
				ctx := requestctx.WithRequestID(context.Background(), "cleanup-request")
				if endpoint == "dashboard" {
					result, err := service.Dashboard(ctx, 1)
					if err != nil || !reflect.DeepEqual(result.ChartData, []int{0, 0, 0, 0, 0, 2, 0}) || len(result.RecentWorkouts) != 1 || result.RecentWorkouts[0].ID != 9 {
						t.Fatalf("Dashboard() = %#v, %v", result, err)
					}
				} else {
					result, err := service.Calendar(ctx, 1, 2026, 8)
					if err != nil || len(result.WorkedOutDays) != 1 || result.WorkedOutDays[0].WorkoutID != 9 {
						t.Fatalf("Calendar() = %#v, %v", result, err)
					}
				}
				if repository.closeCalls != 1 {
					t.Fatalf("CloseStaleWorkouts calls = %d", repository.closeCalls)
				}
				if cleanupFails {
					var record map[string]any
					if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
						t.Fatal(err)
					}
					if record["level"] != "ERROR" || record["request_id"] != "cleanup-request" || strings.Contains(logs.String(), "private record values") {
						t.Fatalf("cleanup log = %s", logs.String())
					}
				} else if logs.Len() != 0 {
					t.Fatalf("unexpected log = %s", logs.String())
				}
			})
		}
	}
}

func TestReadFailuresStillReturnInternalErrors(t *testing.T) {
	now := time.Date(2026, 8, 25, 10, 0, 0, 0, time.UTC)
	for _, operation := range []string{"counts", "history", "calendar"} {
		t.Run(operation, func(t *testing.T) {
			repository := &stubReportingRepository{now: now, closeErr: errors.New("cleanup failed"), failedRead: operation}
			service := NewService(repository, clock.Fixed{Time: now})
			var err error
			if operation == "calendar" {
				_, err = service.Calendar(context.Background(), 1, 2026, 8)
			} else {
				_, err = service.Dashboard(context.Background(), 1)
			}
			if err == nil || apperr.As(err).Status != 500 {
				t.Fatalf("read error = %v, want internal error", err)
			}
		})
	}
}

type stubReportingRepository struct {
	now        time.Time
	closeErr   error
	closeCalls int
	failedRead string
}

func (r *stubReportingRepository) CloseStaleWorkouts(context.Context, int, time.Time) error {
	r.closeCalls++
	return r.closeErr
}

func (r *stubReportingRepository) SetCounts(context.Context, int, time.Time, time.Time) (map[string]int, error) {
	if r.failedRead == "counts" {
		return nil, errors.New("count query failed")
	}
	return map[string]int{"2026-08-24": 2}, nil
}

func (r *stubReportingRepository) RecentWorkouts(context.Context, int, int) ([]WorkoutRow, error) {
	if r.failedRead == "history" {
		return nil, errors.New("history query failed")
	}
	return []WorkoutRow{{ID: 9, Started: r.now.Add(-24 * time.Hour), Ended: r.now.Add(-23 * time.Hour), Notes: "胸"}}, nil
}

func (r *stubReportingRepository) Calendar(context.Context, int, int, int, string) (Calendar, error) {
	if r.failedRead == "calendar" {
		return Calendar{}, errors.New("calendar query failed")
	}
	return Calendar{WorkedOutDates: []int{24}, WorkedOutDays: []WorkedOutDay{{Date: 24, WorkoutID: 9, Type: "胸"}}}, nil
}

var tokyo = time.FixedZone("JST", 9*60*60)

type stubRepository struct {
	setCounts            map[string]int
	weekWorkouts         int
	weekPlanned          int
	weekErr              error
	weekStart, weekEnd   time.Time
	chartStart, chartEnd time.Time
	weekProgressCalls    int
	recentWorkouts       []WorkoutRow
}

func (r *stubRepository) CloseStaleWorkouts(context.Context, int, time.Time) error { return nil }

func (r *stubRepository) SetCounts(_ context.Context, _ int, start, end time.Time) (map[string]int, error) {
	r.chartStart, r.chartEnd = start, end
	return r.setCounts, nil
}

func (r *stubRepository) RecentWorkouts(context.Context, int, int) ([]WorkoutRow, error) {
	return r.recentWorkouts, nil
}

func (r *stubRepository) WeekProgress(_ context.Context, _ int, start, end time.Time) (int, int, error) {
	r.weekProgressCalls++
	r.weekStart, r.weekEnd = start, end
	return r.weekWorkouts, r.weekPlanned, r.weekErr
}

func (r *stubRepository) Calendar(context.Context, int, int, int, string) (Calendar, error) {
	return Calendar{}, nil
}

func TestDashboardChartCoversLastSevenDaysWithDates(t *testing.T) {
	repository := &stubRepository{setCounts: map[string]int{"2026-11-07": 4, "2026-11-11": 9, "2026-11-13": 2}}
	service := NewService(repository, clock.Fixed{Time: time.Date(2026, 11, 13, 10, 0, 0, 0, tokyo)})

	dashboard, err := service.Dashboard(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	if want := []int{4, 0, 0, 0, 9, 0, 2}; !reflect.DeepEqual(dashboard.ChartData, want) {
		t.Fatalf("ChartData = %v, want %v", dashboard.ChartData, want)
	}
	wantDates := []string{"2026-11-07", "2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"}
	if !reflect.DeepEqual(dashboard.ChartDates, wantDates) {
		t.Fatalf("ChartDates = %v, want %v", dashboard.ChartDates, wantDates)
	}
	if !repository.chartStart.Equal(time.Date(2026, 11, 7, 0, 0, 0, 0, tokyo)) || !repository.chartEnd.Equal(time.Date(2026, 11, 14, 0, 0, 0, 0, tokyo)) {
		t.Fatalf("SetCounts range = [%v, %v)", repository.chartStart, repository.chartEnd)
	}
}

func TestDashboardWithoutRecordsKeepsSevenZeroBars(t *testing.T) {
	repository := &stubRepository{}
	service := NewService(repository, clock.Fixed{Time: time.Date(2026, 11, 13, 10, 0, 0, 0, tokyo)})

	dashboard, err := service.Dashboard(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(dashboard)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if got := decoded["chart_data"]; !reflect.DeepEqual(got, []any{0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0}) {
		t.Fatalf("chart_data = %#v, want seven zeros", got)
	}
	if got, ok := decoded["chart_dates"].([]any); !ok || len(got) != 7 {
		t.Fatalf("chart_dates = %#v, want seven dates", decoded["chart_dates"])
	}
	want := map[string]any{"week_start": "2026-11-09", "workout_count": 0.0, "planned_count": 0.0}
	if got := decoded["this_week"]; !reflect.DeepEqual(got, want) {
		t.Fatalf("this_week = %#v, want %#v", got, want)
	}
}

func TestDashboardWeekStartsOnMondayInAppTimezone(t *testing.T) {
	tests := []struct {
		name      string
		now       time.Time
		weekStart time.Time
	}{
		{name: "friday", now: time.Date(2026, 11, 13, 10, 0, 0, 0, tokyo), weekStart: time.Date(2026, 11, 9, 0, 0, 0, 0, tokyo)},
		{name: "monday just after midnight", now: time.Date(2026, 11, 9, 0, 5, 0, 0, tokyo), weekStart: time.Date(2026, 11, 9, 0, 0, 0, 0, tokyo)},
		{name: "sunday night belongs to the same week", now: time.Date(2026, 11, 15, 23, 59, 0, 0, tokyo), weekStart: time.Date(2026, 11, 9, 0, 0, 0, 0, tokyo)},
		{name: "week across a month and year boundary", now: time.Date(2027, 1, 2, 9, 0, 0, 0, tokyo), weekStart: time.Date(2026, 12, 28, 0, 0, 0, 0, tokyo)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			repository := &stubRepository{weekWorkouts: 2, weekPlanned: 3}
			service := NewService(repository, clock.Fixed{Time: test.now})
			dashboard, err := service.Dashboard(context.Background(), 1)
			if err != nil {
				t.Fatal(err)
			}
			if !repository.weekStart.Equal(test.weekStart) || !repository.weekEnd.Equal(test.weekStart.AddDate(0, 0, 7)) {
				t.Fatalf("WeekProgress range = [%v, %v), want week from %v", repository.weekStart, repository.weekEnd, test.weekStart)
			}
			want := WeekProgress{WeekStart: test.weekStart.Format("2006-01-02"), WorkoutCount: 2, PlannedCount: 3}
			if dashboard.ThisWeek != want {
				t.Fatalf("ThisWeek = %+v, want %+v", dashboard.ThisWeek, want)
			}
		})
	}
}

func TestDashboardWeekProgressFailureIsInternalError(t *testing.T) {
	repository := &stubRepository{weekErr: errors.New("db down")}
	service := NewService(repository, clock.Fixed{Time: time.Date(2026, 11, 13, 10, 0, 0, 0, tokyo)})
	_, err := service.Dashboard(context.Background(), 1)
	if appErr := apperr.As(err); appErr == nil || appErr.Status != 500 {
		t.Fatalf("Dashboard() error = %#v, want internal error", err)
	}
}

func (*stubReportingRepository) WeekProgress(context.Context, int, time.Time, time.Time) (int, int, error) {
	return 0, 0, nil
}
