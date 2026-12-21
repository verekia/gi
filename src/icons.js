const paths = {
  table: 'M3 4h18v16H3zM3 9h18M3 14.5h18M10 9v11',
  slash: 'M5 19 19 5',
  check: 'm4 12 5 5L20 6',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  pause: 'M6 4h3v16H6zM15 4h3v16h-3z',
  play: 'M6 4v16l14-8z',
  restart: 'M3 4v6h6M3 10a9 9 0 1 1 2 8',
  down: 'm6 9 6 6 6-6',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink: 'M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  undo: 'm8 4-5 5 5 5M3 9h12a5 5 0 0 1 0 10h-4',
  close: 'M5 5l14 14M19 5 5 19',
}

export function icon(element, name) {
  const fill = ['play', 'pause'].includes(name) ? 'currentColor' : 'none'
  element.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
}

for (const element of document.querySelectorAll('[data-icon]')) icon(element, element.dataset.icon)
