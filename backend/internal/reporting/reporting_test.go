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

type fakeRepository struct {
	minutesByStart map[string]float64
	summary        BodySummary
}

func (f *fakeRepository) CloseStaleWorkouts(context.Context, int, time.Time) error { return nil }

func (f *fakeRepository) SetCounts(context.Context, int, time.Time, time.Time) (map[string]int, error) {
	return map[string]int{}, nil
}

func (f *fakeRepository) RecentWorkouts(context.Context, int, int) ([]WorkoutRow, error) {
	return []WorkoutRow{}, nil
}

func (f *fakeRepository) WorkoutMinutes(_ context.Context, _ int, start, _ time.Time) (float64, error) {
	return f.minutesByStart[start.Format("2006-01-02")], nil
}

func (f *fakeRepository) BodySummary(context.Context, int) (BodySummary, error) {
	return f.summary, nil
}

func (f *fakeRepository) Calendar(context.Context, int, int, int, string) (Calendar, error) {
	return Calendar{}, nil
}

func floatPtr(value float64) *float64 { return &value }
func intPtr(value int) *int           { return &value }

func statByLabel(stats []Stat, label string) *Stat {
	for index := range stats {
		if stats[index].Label == label {
			return &stats[index]
		}
	}
	return nil
}

func TestDashboardStatsComeFromRecordedData(t *testing.T) {
	now := time.Date(2026, 11, 11, 12, 0, 0, 0, time.UTC)
	repository := &fakeRepository{
		// Current 7-day window starts 2026-11-05, previous starts 2026-10-29.
		minutesByStart: map[string]float64{"2026-11-05": 200, "2026-10-29": 100},
		summary: BodySummary{
			WeightKg: floatPtr(68.5), PrevWeightKg: floatPtr(69.0),
			HeartRate: intPtr(72), PrevHeartRate: intPtr(75),
		},
	}
	service := NewService(repository, clock.Fixed{Time: now})
	dashboard, err := service.Dashboard(context.Background(), 1)
	if err != nil {
		t.Fatalf("Dashboard: %v", err)
	}
	if stat := statByLabel(dashboard.Stats, "消費カロリー"); stat == nil || stat.Value != "1,000" || stat.Trend != "+100%" {
		t.Fatalf("calories stat = %+v", stat)
	}
	if stat := statByLabel(dashboard.Stats, "活動時間"); stat == nil || stat.Value != "200" || stat.Trend != "+100分" {
		t.Fatalf("activity stat = %+v", stat)
	}
	if stat := statByLabel(dashboard.Stats, "体重"); stat == nil || stat.Value != "68.5" || stat.Trend != "-0.5kg" {
		t.Fatalf("weight stat = %+v", stat)
	}
	if stat := statByLabel(dashboard.Stats, "心拍数"); stat == nil || stat.Value != "72" || stat.Trend != "-3bpm" {
		t.Fatalf("heart rate stat = %+v", stat)
	}
}

func TestDashboardOmitsUnrecordedBodyStats(t *testing.T) {
	now := time.Date(2026, 11, 11, 12, 0, 0, 0, time.UTC)
	repository := &fakeRepository{minutesByStart: map[string]float64{}}
	service := NewService(repository, clock.Fixed{Time: now})
	dashboard, err := service.Dashboard(context.Background(), 1)
	if err != nil {
		t.Fatalf("Dashboard: %v", err)
	}
	if len(dashboard.Stats) != 2 {
		t.Fatalf("stats = %+v, want only workout-derived stats", dashboard.Stats)
	}
	if stat := statByLabel(dashboard.Stats, "体重"); stat != nil {
		t.Fatalf("weight stat must be omitted without measurements: %+v", stat)
	}
	if stat := statByLabel(dashboard.Stats, "心拍数"); stat != nil {
		t.Fatalf("heart rate stat must be omitted without measurements: %+v", stat)
	}
}

func (*stubReportingRepository) WorkoutMinutes(context.Context, int, time.Time, time.Time) (float64, error) {
	return 0, nil
}

func (*stubReportingRepository) BodySummary(context.Context, int) (BodySummary, error) {
	return BodySummary{}, nil
}
