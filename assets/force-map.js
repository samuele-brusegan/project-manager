/* The graph uses world coordinates. Pan and zoom only move its camera. */
function mountForceGraph(viewport, data, connections, activate) {
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stage = document.createElement('div');
  stage.className = 'graph-stage';
  const drawing = document.createElementNS(svgNamespace, 'svg');
  drawing.setAttribute('aria-hidden', 'true');
  stage.append(drawing);
  viewport.append(stage);

  const nodeByKey = new Map();
  const nodeByButton = new Map();
  const nodes = data.map((item, index) => {
    const angle = index * 2.39996;
    const radius = 24 * Math.sqrt(index);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'graph-dot ' + item.type + (item.dirty ? ' dirty' : '');
    button.dataset[item.type] = item.id;
    button.setAttribute('aria-label', (item.type === 'machine' ? 'Filtra per macchina ' : 'Apri progetto ') + item.name);
    const label = document.createElement('span');
    label.textContent = item.name;
    button.append(label);
    stage.append(button);
    const node = {...item, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius,
      vx:0, vy:0, button, label, degree:0};
    nodeByKey.set(item.key, node);
    nodeByButton.set(button, node);
    button.onclick = () => activate(node);
    return node;
  });
  const edges = connections.map(([from,to]) => {
    const a = nodeByKey.get(from), b = nodeByKey.get(to);
    a.degree++;
    b.degree++;
    const line = document.createElementNS(svgNamespace,'line');
    drawing.append(line);
    return {a,b,line};
  });
  for (const node of nodes) {
    function highlight(active) {
      placeLabels();
      for (const edge of edges) {
        if (edge.a !== node && edge.b !== node) continue;
        edge.line.classList.toggle('neighbor',active);
        (edge.a === node ? edge.b : edge.a).button.classList.toggle('neighbor',active);
      }
    }
    node.button.onfocus = node.button.onblur = placeLabels;
    node.button.onpointerenter = () => highlight(true);
    node.button.onpointerleave = () => highlight(false);
    node.button.style.setProperty('--dot-size', (11 + Math.min(node.degree, 8) * 1.5) + 'px');
  }
  let panX = 0, panY = 0, zoom = 1;
  let gesture = null, frame = 0, remaining = 0, suppressClick = false;
  let cameraTouched = false;

  const REPULSION = 18000, CENTERING = .003, MIN_SEPARATION = 64;
  const LINK_LENGTH = 135, SPRING = .035;

  function step() {
    for (const n of nodes) {
      n.vx -= n.x * CENTERING;
      n.vy -= n.y * CENTERING;
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const other = nodes[j];
        const dx = other.x - n.x, dy = other.y - n.y;
        const r2 = dx * dx + dy * dy;
        const soft = r2 + 18 * 18;
        const push = REPULSION / (soft * Math.sqrt(soft));
        const ax = dx * push, ay = dy * push;
        n.vx -= ax; n.vy -= ay;
        other.vx += ax; other.vy += ay;
        const distance = Math.sqrt(r2);
        if (distance < MIN_SEPARATION) {
          if (distance > 0.01) {
            const spread = (MIN_SEPARATION - distance) / distance * .5;
            n.x -= dx * spread; n.y -= dy * spread;
            other.x += dx * spread; other.y += dy * spread;
          } else {
            const kick = i % 2 ? 4 : -4;
            n.x -= kick; n.y -= kick * .37;
            other.x += kick; other.y += kick * .37;
          }
        }
      }
    }
    for (const {a,b} of edges) {
      const dx = b.x - a.x, dy = b.y - a.y;
      // Distribute tension across a machine's links so hubs stay stable.
      const distance = Math.max(.01, Math.hypot(dx, dy));
      const pull = SPRING * (distance - LINK_LENGTH) / distance;
      const ax = dx * pull, ay = dy * pull;
      a.vx += ax / a.degree; a.vy += ay / a.degree;
      b.vx -= ax / b.degree; b.vy -= ay / b.degree;
    }
    for (const n of nodes) {
      if (gesture?.node === n && gesture.moved) {
        n.vx = n.vy = 0;
        continue;
      }
      n.vx = Math.max(-12, Math.min(12, n.vx * .82));
      n.vy = Math.max(-12, Math.min(12, n.vy * .82));
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  function placeLabels() {
    // Labels keep their pixel size when the camera zooms.
    const boxes = [];
    const items = nodes.map(n => {
      const x = n.x * zoom, y = n.y * zoom;
      const gap = 10 + Math.min(n.degree, 8) * .75;
      boxes.push([x-gap, y-gap, x+gap, y+gap, n]);
      return {n, x, y, gap, w:n.label.offsetWidth, h:n.label.offsetHeight,
        active:n.button.matches(':hover') ? 2 : Number(n.button.matches(':focus-visible'))};
    });
    items.sort((a,b) => b.active - a.active || b.n.degree - a.n.degree);
    for (const {n,x,y,gap,w,h,active} of items) {
      const candidates = [[0,gap],[0,-gap-h],[gap+w/2,-h/2],[-gap-w/2,-h/2],
        [w/3,gap],[-w/3,gap],[w/3,-gap-h],[-w/3,-gap-h]];
      let placed = false;
      for (const [dx,dy] of candidates) {
        const l = x+dx-w/2, t = y+dy, r = l+w, b = t+h;
        if (boxes.some(([left,top,right,bottom,owner]) =>
          owner !== n && (!active || !owner) &&
          l < right+2 && r > left-2 && t < bottom+2 && b > top-2)) continue;
        boxes.push([l,t,r,b]);
        n.label.style.left = (15+dx)+'px';
        n.label.style.top = (15+dy)+'px';
        placed = true;
        break;
      }
      n.label.style.visibility = placed ? 'visible' : 'hidden';
    }
  }

  function paint() {
    placeLabels();
    stage.style.transform = 'translate(' + panX + 'px,' + panY + 'px)';
    for (const n of nodes) {
      n.button.style.left = n.x * zoom + 'px';
      n.button.style.top = n.y * zoom + 'px';
    }
    for (const {a,b,line} of edges) {
      line.setAttribute('x1', a.x * zoom);
      line.setAttribute('y1', a.y * zoom);
      line.setAttribute('x2', b.x * zoom);
      line.setAttribute('y2', b.y * zoom);
    }
  }

  function fit() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX,n.x); maxX = Math.max(maxX,n.x);
      minY = Math.min(minY,n.y); maxY = Math.max(maxY,n.y);
    }
    zoom = Math.min(1.5, Math.max(.05, Math.min(
      (viewport.clientWidth - 96) / Math.max(100,maxX - minX),
      (viewport.clientHeight - 96) / Math.max(100,maxY - minY)
    )));
    panX = -(minX + maxX) / 2 * zoom;
    panY = -(minY + maxY) / 2 * zoom;
  }

  function animate() {
    frame = 0;
    if (!viewport.isConnected || viewport.clientWidth === 0) return;
    step();
    remaining--;
    if (!cameraTouched && remaining % 10 === 0) fit();
    paint();
    if (remaining > 0 || gesture?.moved) frame = requestAnimationFrame(animate);
  }

  function wake(ticks = 150) {
    if (reducedMotion) { paint(); return; }
    remaining = ticks;
    if (!frame) frame = requestAnimationFrame(animate);
  }

  viewport.addEventListener('pointerdown', event => {
    if (gesture || event.button !== 0 || !event.isPrimary) return;
    const button = event.target.closest('.graph-dot');
    const node = nodeByButton.get(button);
    suppressClick = false;
    gesture = {id:event.pointerId, node, clientX:event.clientX, clientY:event.clientY,
      x:node ? node.x : panX, y:node ? node.y : panY, moved:false};
  });
  viewport.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.clientX, dy = event.clientY - gesture.clientY;
    if (!gesture.moved && Math.hypot(dx,dy) < 5) return;
    if (!gesture.moved) {
      gesture.moved = true;
      cameraTouched = true;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('dragging');
    }
    if (gesture.node) {
      gesture.node.x = gesture.x + dx / zoom;
      gesture.node.y = gesture.y + dy / zoom;
      wake();
    } else {
      panX = gesture.x + dx;
      panY = gesture.y + dy;
      paint();
    }
  });
  function endPointer(event) {
    if (gesture?.id !== event.pointerId) return;
    suppressClick = gesture.moved;
    gesture = null;
    viewport.classList.remove('dragging');
    if (suppressClick) setTimeout(() => { suppressClick = false; }, 0);
  }
  viewport.addEventListener('pointerup', endPointer);
  // Capture is on the viewport after a drag. Leave handles a press that never became a drag.
  viewport.addEventListener('pointercancel', endPointer);
  viewport.addEventListener('lostpointercapture', endPointer);
  viewport.addEventListener('pointerleave', event => {
    if (gesture && !gesture.moved) endPointer(event);
  });
  viewport.addEventListener('click', event => {
    if (suppressClick && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  viewport.parentElement.querySelector('.graph-controls').onclick = event => {
    const action = event.target.closest('button')?.dataset.graphAction;
    if (!action) return;
    cameraTouched = true;
    if (action === 'fit') fit();
    else {
      const next = Math.max(.05, Math.min(4, zoom * (action === 'in' ? 1.3 : 1/1.3)));
      panX *= next / zoom;
      panY *= next / zoom;
      zoom = next;
    }
    paint();
  };
  for (let i = 0; i < (nodes.length > 400 ? 12 : 55); i++) step();
  fit();
  paint();
  wake();
}
