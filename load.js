import http from 'k6/http';
import { check } from 'k6';

// Fixed plan: 300 virtual users held for 60 seconds, no ramp-up.
// Read-only: GET / and GET /api/stats only.
export const options = {
  scenarios: {
    main: {
      executor: 'constant-vus',
      vus: 300,
      duration: '60s',
      gracefulStop: '3s',
    },
  },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'max'],
  discardResponseBodies: true,
  thresholds: {},
};

const BASE = 'https://tansip.vercel.app';

export default function () {
  const home = http.get(BASE + '/', { tags: { name: 'home' } });
  check(home, { 'home ok': (r) => r.status === 200 });
  const stats = http.get(BASE + '/api/stats', { tags: { name: 'stats' } });
  check(stats, { 'stats ok': (r) => r.status === 200 });
}

export function handleSummary(data) {
  return {
    '/tmp/k6-summary.json': JSON.stringify(data),
  };
}
