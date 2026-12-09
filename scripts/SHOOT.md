# Screenshot plan

Run the radar first, then open these paths from the output tree (`MAKEFUN_OUTPUT_DIR`) so that
`dashboard/index.html` has both `../data.js` and its own `data.js` available.

Window size for every capture: **1440 × 900** (device scale 1, browser chrome excluded, page not
scrolled after load).

1. **Board** — open `dashboard/index.html`, capture `screenshots/1-board.png`.
2. **Detail** — open `dashboard/index.html?slug=usdt0` (rank 1 on this snapshot), capture `screenshots/2-detail.png`.
3. **Filtered** — open `dashboard/index.html?chain=Ethereum`, capture `screenshots/3-filtered.png`.
