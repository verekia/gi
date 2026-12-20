const paths = {
  table: 'M3 4h18v16H3zM3 9h18M3 14.5h18M10 9v11',
  slash: 'M5 19 19 5',
  check: 'm4 12 5 5L20 6',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  pause: 'M6 4h3v16H6zM15 4h3v16h-3z',
  play: 'M6 4v16l14-8z',
  restart: 'M3 4v6h6M3 10a9 9 0 1 1 2 8',
  down: 'm6 9 6 6 6-6',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink: 'M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  undo: 'm8 4-5 5 5 5M3 9h12a5 5 0 0 1 0 10h-4',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19',
  wall: 'M2 4h20v16H2zM2 9h20M2 15h20M12 4v5m-5 0v6m10-6v6m-5 0v5',
  fog: 'M5 5h14M2 10h10m4 0h6M3 15h4m4 0h10M6 20h12',
  erase: 'm3 13 10-10q1-1 2 0l6 6q1 1 0 2L11 21H9l-6-6q-1-1 0-2M8 8l8 8m-6 5h11',
  plus: 'M12 5v14M5 12h14',
  close: 'M5 5l14 14M19 5 5 19',
  hint: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5m0-9v.4',
}

export function icon(element, name) {
  const fill = ['play', 'pause'].includes(name) ? 'currentColor' : 'none'
  element.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
}

for (const element of document.querySelectorAll('[data-icon]')) icon(element, element.dataset.icon)
