(function (global) {
  'use strict';
  function attach(svg, {length, x, y, top, bottom, initial, describe, inspect, pin}) {
    let pinned = initial, active;
    const mark = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
    const guide = mark('line'), dot = mark('circle');
    guide.setAttribute('class', 'lifetime-cursor');
    guide.setAttribute('y1', top);
    guide.setAttribute('y2', bottom);
    dot.setAttribute('class', 'lifetime-selected');
    dot.setAttribute('r', 5);
    for (const el of [guide, dot]) {
      el.setAttribute('pointer-events', 'none');
      el.setAttribute('aria-hidden', 'true');
      svg.append(el);
    }
    svg.setAttribute('role', 'slider');
    svg.setAttribute('tabindex', '0');
    svg.setAttribute('aria-orientation', 'horizontal');
    svg.setAttribute('aria-valuemin', '1');
    svg.setAttribute('aria-valuemax', String(length));
    function show(i) {
      if (i === active || i < 0 || i >= length) return;
      active = i;
      const px = x(i), py = y(i);
      guide.setAttribute('x1', px);
      guide.setAttribute('x2', px);
      dot.style.display = Number.isFinite(py) ? '' : 'none';
      if (Number.isFinite(py)) { dot.setAttribute('cx', px); dot.setAttribute('cy', py); }
      svg.setAttribute('aria-valuenow', String(i + 1));
      svg.setAttribute('aria-valuetext', describe(i));
      inspect(i);
    }
    function select(i) {
      if (!Number.isInteger(i) || i < 0 || i >= length) return;
      pinned = i;
      pin?.(i);
      show(i);
    }
    function indexAt(event) {
      const point = event.target.closest?.('[data-cursor-index]');
      if (point) return Number(point.getAttribute('data-cursor-index'));
      const transform = svg.getScreenCTM();
      if (!transform) return pinned;
      const {x: target} = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
      let lo = 0, hi = length - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (x(mid) < target) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && target - x(lo - 1) < x(lo) - target ? lo - 1 : lo;
    }
    const hover = event => { if (event.pointerType !== 'touch') show(indexAt(event)); };
    svg.addEventListener('pointerover', hover);
    svg.addEventListener('pointermove', hover);
    svg.addEventListener('pointerleave', () => show(pinned));
    svg.addEventListener('click', event => { select(indexAt(event)); svg.focus({preventScroll:true}); });
    svg.addEventListener('keydown', event => {
      const indices = {ArrowLeft:pinned-1, ArrowDown:pinned-1, ArrowRight:pinned+1, ArrowUp:pinned+1, Home:0, End:length-1};
      if (!Object.hasOwn(indices, event.key)) return;
      event.preventDefault();
      select(Math.max(0, Math.min(length - 1, indices[event.key])));
    });
    show(initial);
    return {select};
  }
  global.SJBookstoreChartCursor = {attach};
})(globalThis);
