package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSchedulePreviewDST(t *testing.T) {
	for _, tc := range []struct {
		freq, start, second string
		want                []string
	}{
		{"weekly", "2027-03-12T15:00", "", []string{"2027-03-12T20:00:00Z", "2027-03-19T19:00:00Z", "2027-03-26T19:00:00Z"}},
		{"daily", "2027-03-13T02:30", "17:00", []string{"2027-03-13T07:30:00Z", "2027-03-13T22:00:00Z", "2027-03-14T21:00:00Z"}},
		{"daily", "2027-11-06T01:30", "", []string{"2027-11-06T05:30:00Z", "2027-11-07T05:30:00Z", "2027-11-08T06:30:00Z"}},
		{"weekdays", "2027-03-12T23:00", "", []string{"2027-03-13T04:00:00Z", "2027-03-16T03:00:00Z", "2027-03-17T03:00:00Z"}},
		{"once", "2027-03-14T02:30", "", nil},
		{"daily", "2027-03-12T08:00", "07:30", nil},
	} {
		s := newTestScheduler(t, "", "replay", &runRecorder{}, &fakeClock{t: schedT0})
		body, _ := json.Marshal(map[string]string{"action": "preview", "frequency": tc.freq, "localAt": tc.start, "secondTime": tc.second, "timeZone": "America/New_York"})
		rr := httptest.NewRecorder()
		s.ServeHTTP(rr, httptest.NewRequest("POST", "/api/schedules", strings.NewReader(string(body))))
		if tc.want == nil {
			if rr.Code != 400 {
				t.Errorf("invalid preview accepted %s", body)
			}
			continue
		}
		var resp struct {
			At       string
			Upcoming []string
		}
		if json.Unmarshal(rr.Body.Bytes(), &resp) != nil || rr.Code != 200 || strings.Join(resp.Upcoming, ",") != strings.Join(tc.want, ",") || resp.At != tc.want[0] {
			t.Errorf("preview %s got %s", body, rr.Body)
		}
		if len(schedGet(t, s).Tasks) != 0 {
			t.Fatal("preview created a task")
		}
	}
}

func TestScheduleTwiceDailyAndTelegram(t *testing.T) {
	dir := t.TempDir()
	clk := &fakeClock{t: schedT0}
	rec := &runRecorder{}
	s := newTestScheduler(t, dir, "managed", rec, clk)
	req := schedCreate("day", "daily", "2026-12-16T09:00:00Z")
	req["timeZone"] = "Europe/Paris"
	req["secondTime"] = "18:00"
	req["delivery"] = "telegram"
	req["delivery"] = "fax"
	if code, _, _ := schedPost(t, s, req); code != 400 {
		t.Fatalf("unknown channel %d", code)
	}
	req["delivery"] = "telegram"
	pairing := strings.Repeat("a", 32)
	req["pairingID"] = pairing
	if code, _, msg := schedPost(t, s, req); code != 200 {
		t.Fatal(msg)
	}
	s.Close()
	s = newTestScheduler(t, dir, "managed", rec, clk)
	task := schedGet(t, s).Tasks[0]
	if task.PairingID != pairing || task.TimeZone != "Europe/Paris" || task.SecondTime != "18:00" {
		t.Fatalf("lost settings %+v", task)
	}
	deliveries := make(chan string, 2)
	s.setDelivery(func(ctx context.Context, _, out string) error {
		if ctx.Value(telegramPairingContextKey{}) != pairing {
			t.Error("wrong delivery pairing")
		}
		deliveries <- out
		return errors.New("sensitive failure")
	})
	clk.add(time.Hour)
	s.kick()
	schedWaitFor(t, "morning run", func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 1 })
	task = schedGet(t, s).Tasks[0]
	if *task.NextRun != "2026-12-16T17:00:00Z" || len(deliveries) != 1 || <-deliveries != "done: p-day" {
		t.Fatalf("wrong delivery or next run %+v", task)
	}
	run := task.Runs[0]
	if run.Status != "success" || run.Output != "done: p-day" || run.DeliveryError == "" || strings.Contains(run.DeliveryError, "sensitive") {
		t.Fatalf("lost result or leaked error %+v", run)
	}
	if code, _, msg := schedPost(t, s, map[string]any{"action": "update", "id": task.ID, "confirmLive": true, "delivery": ""}); code != 200 {
		t.Fatal(msg)
	}
	clk.add(8 * time.Hour)
	s.kick()
	schedWaitFor(t, "evening run", func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 2 })
	task = schedGet(t, s).Tasks[0]
	if *task.NextRun != "2026-12-17T09:00:00Z" || len(deliveries) != 0 || task.Runs[0].Status != "success" {
		t.Fatalf("wrong evening result %+v", task)
	}
}

func TestScheduleDelivery(t *testing.T) {
	clk := &fakeClock{t: schedT0}
	pairing := strings.Repeat("b", 32)
	payload := schedCreate("weekly", "weekly", "2026-12-18T15:00:00Z")
	payload["delivery"] = "telegram"
	payload["pairingID"] = pairing
	replay := newTestScheduler(t, "", "replay", &runRecorder{}, clk)
	if code, _, _ := schedPost(t, replay, payload); code != 400 {
		t.Fatalf("replay accepted delivery: %d", code)
	}
	s := newTestScheduler(t, t.TempDir(), "managed", &runRecorder{}, clk)
	code, res, msg := schedPost(t, s, payload)
	if code != 200 {
		t.Fatal(msg)
	}
	run := map[string]any{"action": "run", "id": res.Tasks[0].ID, "confirmLive": true}
	if code, _, msg := schedPost(t, s, run); code != 200 {
		t.Fatal(msg)
	}
	schedWaitFor(t, "missing delivery callback", func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 1 })
	first := schedGet(t, s).Tasks[0].Runs[0]
	if first.Status != "success" || first.Output != "done: p-weekly" || first.DeliveryError == "" {
		t.Fatal(first)
	}
	s.setDelivery(func(ctx context.Context, _, out string) error {
		if ctx.Value(telegramPairingContextKey{}) != pairing || out != "done: p-weekly" {
			return errors.New("unexpected pairing or output")
		}
		return nil
	})
	if code, _, msg := schedPost(t, s, run); code != 200 {
		t.Fatal(msg)
	}
	schedWaitFor(t, "successful delivery", func() bool { return len(schedGet(t, s).Tasks[0].Runs) == 2 })
	second := schedGet(t, s).Tasks[0].Runs[0]
	if second.DeliveryError != "" || second.Status != "success" || second.Output != "done: p-weekly" {
		t.Fatal(second)
	}
}
