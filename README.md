Load test page for tansip.vercel.app.

One page, one button. Pressing it runs k6 for 60 seconds (ramp 50 -> 150 -> 300 virtual users) against
two read-only endpoints, GET / and GET /api/stats, and shows live progress plus the summary numbers.

Server-side limits (not in the page): target URL is fixed, one run at a time, 30 second cooldown,
hard stop after the plan, stop button kills k6.

Authorised by the site owner. The numbers come from a single small container, so the load generator
itself is modest.
