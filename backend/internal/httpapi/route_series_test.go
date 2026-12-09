package httpapi

import (
	"slices"
	"strings"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/observability"
)

// A starting process has every route's request counters at zero, before any request (30.35):
// Prometheus's increase() sees nothing in a series whose first sample is already 1, so a pod's
// first 5xx on a route would not reach the availability SLO. The first request is then a step
// from 0 to 1.
func TestRouteSeriesExistAtZeroBeforeTheFirstRequest(t *testing.T) {
	hs := newHarness(t, nil)
	requests := func(route, class string) float64 {
		t.Helper()
		method, _, _ := strings.Cut(route, " ")
		// GetMetricWithLabelValues would create the series: read what the registry exposes instead.
		for _, s := range seriesOf(t, hs.metrics, "http_server_requests_total") {
			if s.labels["route"] == route && s.labels["method"] == method && s.labels["status_class"] == class && s.labels["traffic"] == "real" {
				return s.value
			}
		}
		return -1 // not exposed
	}
	for _, class := range []string{"2xx", "4xx", "5xx"} {
		for _, route := range []string{"GET /api/v1/meta", "POST /api/v1/transactions/query", "GET /healthz", "POST /api/v1/assistant/chats"} {
			if got := requests(route, class); got != 0 {
				t.Errorf("before any request, %s %s = %v, want a series at 0", route, class, got)
			}
		}
	}

	// Bounded: three counters for each route with a method, nothing for the catch-alls or for
	// synthetic traffic, and a histogram only where the latency objective reads it.
	series := seriesOf(t, hs.metrics, "http_server_requests_total")
	routes := map[string]bool{}
	for _, s := range series {
		route := s.labels["route"]
		routes[route] = true
		if route == "unmatched" || s.labels["traffic"] != "real" || !strings.HasPrefix(route, s.labels["method"]+" ") {
			t.Errorf("unexpected series at start: %v", s.labels)
		}
	}
	if len(routes) < 150 || len(series) != 3*len(routes) {
		t.Errorf("%d series for %d routes at start, want three for each of the API's routes", len(series), len(routes))
	}
	var timed []string
	for _, s := range seriesOf(t, hs.metrics, "http_server_request_duration_seconds") {
		route := s.labels["route"]
		timed = append(timed, route)
		if s.value != 0 || s.labels["traffic"] != "real" || !latencySLORoute(route) {
			t.Errorf("unexpected histogram at start (count %v): %v", s.value, s.labels)
		}
	}
	if !slices.Contains(timed, "POST /api/v1/transactions/query") || !slices.Contains(timed, "POST /api/v1/insights/summary") {
		t.Errorf("histograms at start: %v, want the table query and the insight charts", timed)
	}
	t.Logf("at start: %d request series for %d routes, %d histograms", len(series), len(routes), len(timed))

	if w := hs.do("GET", "/api/v1/meta", nil); w.Code != 200 {
		t.Fatalf("GET /meta = %d", w.Code)
	}
	if got := requests("GET /api/v1/meta", "2xx"); got != 1 {
		t.Errorf("after the first request, GET /api/v1/meta 2xx = %v, want 1", got)
	}
	if got := requests("GET /api/v1/meta", "5xx"); got != 0 {
		t.Errorf("after a 2xx, GET /api/v1/meta 5xx = %v, want 0", got)
	}
}

// The routes named here are the ones the latency rules select (`$lat` in the observability
// chart's prometheusrule.yaml): POST /api/v1/(transactions/query|insights/.*).
func TestLatencySLORoute(t *testing.T) {
	for pattern, want := range map[string]bool{
		"POST /api/v1/transactions/query":  true,
		"POST /api/v1/insights/summary":    true,
		"POST /api/v1/transactions/export": false,
		"GET /api/v1/insights/summary":     false,
		"GET /api/v1/meta":                 false,
	} {
		if got := latencySLORoute(pattern); got != want {
			t.Errorf("latencySLORoute(%q) = %v, want %v", pattern, got, want)
		}
	}
}

type series struct {
	labels map[string]string
	value  float64 // a counter's value, a histogram's count
}

// seriesOf reads one metric family from the registry as a scrape would.
func seriesOf(t *testing.T, m *observability.Metrics, name string) []series {
	t.Helper()
	families, err := m.Registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	var out []series
	for _, f := range families {
		if f.GetName() != name {
			continue
		}
		for _, metric := range f.GetMetric() {
			s := series{labels: map[string]string{}, value: metric.GetCounter().GetValue()}
			for _, l := range metric.GetLabel() {
				s.labels[l.GetName()] = l.GetValue()
			}
			if h := metric.GetHistogram(); h != nil {
				s.value = float64(h.GetSampleCount())
			}
			out = append(out, s)
		}
	}
	return out
}
