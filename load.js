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

function probe(url, tag) {
  const res = http.get(url, { tags: { name: tag } });
  const cls = String(res.status || 0);
  check(res, { [tag + ' ' + cls]: () => true });
}

export default function () {
  probe(BASE + '/', 'home');
  probe(BASE + '/api/stats', 'stats');
}

export function handleSummary(data) {
  return {
    '/tmp/k6-summary.json': JSON.stringify(data),
  };
}
