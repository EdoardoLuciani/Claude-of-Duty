// At the same W5 solid pier, the mesh can draw through the wall, but the
// foreground probe must stay inside. Run after the fixed dynamic poses.
export async function viewWallLighting(): Promise<{
  exposed: number;
  clipped: number;
  firstInside: number;
  outdoorView: number;
}> {
  const e = window.__ENGINE__!,
    world = e.ctx.get('world'),
    cam = e.camera;
  const player = e.ctx.get('player'),
    vm = e.ctx.get('weapons').viewmodel,
    pump = window.__PUMP__!,
    measure = window.__MEASURE_FIELD__!;
  world.levelToWorld(-19.2, 1.65, 32, cam.position);
  cam.lookAt(world.levelToWorld(-20, 1.65, 32));
  player.teleport(cam.position, cam.rotation);
  await pump(8);
  const [, outdoorView] = await measure({ position: cam.position.toArray(), receiver: 'view' });

  // Jump behind the solid pier without giving the outdoor history time to fade.
  world.levelToWorld(-18.02, 1.65, 32, cam.position);
  cam.lookAt(world.levelToWorld(-20, 1.65, 32));
  player.teleport(cam.position, cam.rotation);
  vm.syncToCamera();
  const position = vm.muzzleWorld(cam.position.clone()).toArray();
  const [, firstInside] = await measure({ position, receiver: 'view' });
  await pump(8);
  const [, exposed] = await measure({ position });
  const [, clipped] = await measure({ position, receiver: 'view' });
  return { exposed, clipped, firstInside, outdoorView };
}

type Sweep = { start: number; firstStep: number; maxStep: number; settled: number };

// Continuously move the camera at real strafe (W2 storefront, mark 005) and
// run (W5 doorway) speeds, reading the rendered viewmodel luminance each
// frame without pausing or settling the probe mid-sweep. Frames step on a fixed
// 60 fps clock so the blend sees the same dt however long each readback takes.
export async function viewStrafeLighting(
  sceneLux: number
): Promise<{ strafe: Sweep; sprint: Sweep }> {
  const e = window.__ENGINE__!,
    cam = e.camera,
    player = e.ctx.get('player'),
    vm = e.ctx.get('weapons').viewmodel,
    render = e.ctx.get('render'),
    graph = render._graph!,
    pump = window.__PUMP__!;
  const viewNits = async (): Promise<number> => {
    const rt = graph.viewPass.renderTarget,
      x0 = Math.floor(rt.width * 0.25),
      y0 = Math.floor(rt.height * 0.35);
    const pixels = await render.renderer.readRenderTargetPixelsAsync(
      rt,
      x0,
      y0,
      rt.width - x0,
      rt.height - y0
    );
    const data = new Float16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2);
    let sum = 0,
      count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 0.9) continue;
      const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (!Number.isFinite(y) || y < 0) continue;
      sum += y;
      count++;
    }
    if (!count) throw Error('viewmodel pass produced no opaque foreground pixels');
    return ((sum / count) * sceneLux) / graph.preGain.value;
  };
  const sweep = async (
    hour: number,
    steps: number,
    poseAt: (i: number) => void
  ): Promise<Sweep> => {
    const move = (i: number): void => {
      poseAt(i);
      player.teleport(cam.position, cam.rotation);
      vm.syncToCamera();
    };
    window.__APPLY_SHOT__!('weapon');
    e.ctx.get('sky').setTimeOfDay(hour);
    move(0);
    await pump(12);
    // Step inside rAF: three.js advances its frame, and the probe update, per animation frame.
    let clock = performance.now();
    const frame = (): Promise<void> =>
      new Promise((resolve): void => {
        requestAnimationFrame((): void => {
          e.step((clock += 1000 / 60));
          resolve();
        });
      });
    let start = 0,
      prev = 0,
      firstStep = 0,
      maxStep = 0;
    for (let i = 0; i < steps; i++) {
      move(i);
      await frame();
      const value = await viewNits();
      if (i === 0) start = value;
      else {
        const step = Math.abs(Math.log2(Math.max(0.1, value) / Math.max(0.1, prev)));
        if (i === 1) firstStep = step;
        maxStep = Math.max(maxStep, step);
      }
      prev = value;
    }
    e.step(performance.now()); // Resync the engine clock before pumping in real time.
    await pump(60);
    return { start, firstStep, maxStep, settled: await viewNits() };
  };

  // Mark 005: continuous 4.2 m/s strafe across W2 storefront at 60 fps.
  const eye = cam.position.clone().set(-7.293, 2.092, 7.536),
    forward = cam.position.clone().set(0.866535, -0.122934, -0.48374),
    side = cam.position.clone().set(-forward.z, 0, forward.x).normalize(),
    aim = eye.clone();
  const strafe = await sweep(17.772195, 42, (i): void => {
    cam.position.copy(eye).addScaledVector(side, -1.4 + (i * 4.2) / 60);
    cam.lookAt(aim.copy(cam.position).add(forward));
  });

  // W5 doorway: continuous 0.2 m/frame (12 m/s at 60 fps) from sunlit street into dim interior.
  const sprint = await sweep(16.5, 25, (i): void => {
    const t = i / 24;
    cam.position.set(13.54 + (9.5 - 13.54) * t, 1.65, 27.12 + (29.7 - 27.12) * t);
    cam.lookAt(8.0, 1.45, 30.6);
  });

  return { strafe, sprint };
}

// The briefing changes the hour while gameplay time is frozen. The weapon must
// relight with the world then, not when time resumes.
export async function viewFrozenHour({
  day,
  night,
}: {
  day: number;
  night: number;
}): Promise<{ day: number; frozen: number; settled: number }> {
  const e = window.__ENGINE__!,
    world = e.ctx.get('world'),
    sky = e.ctx.get('sky'),
    cam = e.camera,
    pump = window.__PUMP__!,
    measure = window.__MEASURE_FIELD__!;
  world.levelToWorld(-19.2, 1.65, 32, cam.position);
  cam.lookAt(world.levelToWorld(-20, 1.65, 32));
  e.ctx.get('player').teleport(cam.position, cam.rotation);
  sky.setTimeOfDay(day);
  await pump(30);
  const position = cam.position.toArray();
  const [, dayView] = await measure({ position, receiver: 'view' });
  e.setGameplaySuspended(true);
  try {
    sky.setTimeOfDay(night);
    await pump(30);
    const [, frozen] = await measure({ position, receiver: 'view' });
    e.setGameplaySuspended(false);
    await pump(60);
    const [, settled] = await measure({ position, receiver: 'view' });
    return { day: dayView, frozen, settled };
  } finally {
    e.setGameplaySuspended(false);
  }
}

// Executed inside the Survival page. Measure scene-linear beauty for the sun
// leak and the *moving, composited* frame for the half-res fog regression.
export async function interiorLighting(sceneLux: number): Promise<{
  inside: number;
  outside: number;
  plaster: number;
  joist: number;
  floor: number;
  rms: number;
  wallDepth: number;
}> {
  const e = window.__ENGINE__!,
    pump = window.__PUMP__!,
    camera = e.camera;
  const r = e.ctx.get('render'),
    graph = r._graph!,
    world = e.ctx.get('world'),
    player = e.ctx.get('player');
  window.__APPLY_SHOT__!('roomDay');
  world.levelToWorld(-10.82, 1.65, 29.18, camera.position);
  camera.lookAt(world.levelToWorld(-18.5, 2.5, 34.08));
  camera.fov = 75;
  camera.updateProjectionMatrix();
  player.teleport(camera.position, camera.rotation);
  await pump(150);
  const Y = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const normal = world
    .levelToWorld(-1, 0, 0)
    .sub(world.levelToWorld(0, 0, 0))
    .normalize()
    .toArray();
  const air = async (x: number): Promise<number> => {
    const [r, g, b] = await window.__MEASURE_FIELD__!({
      position: world.levelToWorld(x, 1.7, 32).toArray(),
      normal,
    });
    return Y(r, g, b);
  };
  const inside = await air(-18.1),
    outside = await air(-19.15);
  // Medians on shaded plaster, a shaded joist, and a patch of sun through an
  // actual window. Comparing beauty (not just indirect lux) exercises the CSM.
  const nits = async (x: number, y: number, z: number): Promise<number> => {
    const rt = r.hdrRt,
      p = world.levelToWorld(x, y, z).project(camera);
    const pixels = await r.renderer.readRenderTargetPixelsAsync(
      rt,
      Math.floor(((1 + p.x) * rt.width) / 2) - 1,
      Math.floor(((1 - p.y) * rt.height) / 2) - 1,
      3,
      3
    );
    const data = new Float16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2);
    return (
      (Array.from({ length: 9 }, (_, i): number =>
        Y(data[4 * i], data[4 * i + 1], data[4 * i + 2])
      ).sort((a, b): number => a - b)[4] *
        sceneLux) /
      graph.preGain.value
    );
  };
  const plaster = await nits(-18.142, 2.238, 37.675),
    joist = await nits(-15.125, 3.21, 30.937),
    floor = await nits(-16.204, 0.158, 35.658);

  const wall = world.levelToWorld(-18.16, 1.9, 31.6);
  world.levelToWorld(-12.5, 1.9, 31.6, camera.position);
  camera.lookAt(wall);
  player.teleport(camera.position, camera.rotation);
  await pump(150);
  const target = r.viewRt.clone(),
    { width, height } = target;
  const metresPerPixel =
    (2 * camera.position.distanceTo(wall) * Math.tan((camera.fov * Math.PI) / 360)) / height;
  const side = 32,
    last = new Float64Array(side * side),
    screen = wall.clone();
  const draw = graph.render.bind(graph);
  let squared = 0,
    count = 0,
    wallDepth = 0;
  try {
    // Read the moving frame itself, not a second draw with a stationary camera.
    graph.render = (): void => {
      r.renderer.setRenderTarget(target);
      try {
        draw();
      } finally {
        r.renderer.setRenderTarget(null);
      }
    };
    for (let i = 0; i < 24; i++) {
      // Strafe parallel to the flat plaster, keeping the same material samples
      // aligned to pixel centres each frame (no optical flow or image warp).
      world.levelToWorld(-12.5, 1.9, 31.6 + i * metresPerPixel, camera.position);
      player.teleport(camera.position, camera.rotation);
      await pump(1);
      screen.copy(wall).project(camera);
      if (Math.abs(0.5 * width * screen.x - i) > 1 || Math.abs(0.5 * height * screen.y) > 1)
        throw Error('camera did not follow the registered wall patch');
      const pixels = await r.renderer.readRenderTargetPixelsAsync(
        target,
        (width - side) / 2 + i,
        (height - side) / 2,
        side,
        side
      );
      const data = new Float16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2);
      // Scan the solid pier at sill height as jitter crosses the old seam.
      // Read opaque depth so bloom/TAA cannot hide a gap behind the plaster.
      const depth = await r.renderer.readRenderTargetPixelsAsync(
        graph.prePass.renderTarget,
        width / 2 - 10 + i,
        height / 2 + 40,
        80,
        16
      );
      const metres = new Float16Array(depth.buffer, depth.byteOffset, depth.byteLength / 2);
      // Zero depth is sky, which the caller's bound rejects as see-through.
      for (let j = 0; j < metres.length; j += 4)
        wallDepth = Math.max(wallDepth, metres[j] > 0 ? metres[j] : Infinity);
      let sum = 0,
        sumSq = 0;
      for (let j = 0; j < last.length; j++) {
        const k = 4 * j,
          value = 255 * Y(data[k], data[k + 1], data[k + 2]);
        if (!(value > 1 && value < 254)) throw Error('motion sample missed shaded plaster');
        const change = value - last[j];
        sum += change;
        sumSq += change * change;
        last[j] = value;
      }
      // Ignore a common brightness change (the camera meter remains live).
      if (i) {
        squared += sumSq - (sum * sum) / last.length;
        count += last.length;
      }
    }
  } finally {
    graph.render = draw;
    target.dispose();
  }
  return { inside, outside, plaster, joist, floor, rms: Math.sqrt(squared / count), wallDepth };
}
