/**
 * الشخصية الرمضانية 3D الحقيقية (Three.js + GLB مريّج بمفاصل).
 * الموديل الحالي (من وكيل محمد، Blender): 17 عظمة و6 حركات جاهزة
 * Idle / Wave / Walk / Jump / Dua / Thinking بتشتغل بـAnimationMixer
 * مع crossfade. الإيد نازلة طبيعي في Idle فمفيش أي تعديل إجرائي.
 *
 * وضع الشريط العلوي: الشخصية صغيرة خالص جنب اسم الموقع، ثابتة
 * وحركة خفيفة بس (تنفس + رمش من Idle)، والفانوس باين في إيدها،
 * والرندر بيتهدّى لـ24fps. الدوسة عليها تلوّح وتفتح لوحة الشات
 * (ai-chat). لو WebGL أو الـCDN أو الموديل فشلوا، الريج الطبقي
 * 2.5D بيفضل شغال في نفس المكان.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.RamadanMascot3D) return;

  var THREE_CDN = 'https://cdn.jsdelivr.net/npm/three@0.160.0/';
  var MODEL_URL = 'models/assistant-mascot.glb?v=nafha15';
  var LANTERN_URL = 'models/lantern.glb?v=nafha15';
  // مقاس المسرح الكامل للشخصية الموسّعة؛ الحاوية الراكنة بتقصّ منه
  var STAGE_W = 104, STAGE_H = 146;

  function ensureImportMap() {
    if (document.querySelector('script[type="importmap"]')) return;
    var map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({
      imports: {
        three: THREE_CDN + 'build/three.module.min.js',
        'three/addons/': THREE_CDN + 'examples/jsm/'
      }
    });
    document.head.appendChild(map);
  }

  function mount(fab, opts) {
    opts = opts || {};
    var reduced = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var state = {
      ready: false, failed: false, mode: 'loading', anim: null,
      rotationY: 0, docked: true, side: 'left', disposed: false
    };
    window.__mascot3D = state;

    var canvas = document.createElement('canvas');
    canvas.className = 'ai-mascot-3d';
    canvas.setAttribute('aria-hidden', 'true');
    fab.appendChild(canvas);

    var renderer = null, scene = null, camera = null, group = null;
    var lanternLight = null, materials = [];
    var lantern = null, lanternMats = [], wristL = null, wristR = null, lanternOpacity = 0;
    var THREEref = null, tmpV = null;
    var mixer = null, actions = {}, currentAction = null, waveTimer = 0;
    function playAnim(name, fade) {
      var next = actions[name];
      if (!next || next === currentAction) return;
      next.reset().setEffectiveWeight(1).fadeIn(fade == null ? 0.35 : fade).play();
      if (currentAction) currentAction.fadeOut(fade == null ? 0.35 : fade);
      currentAction = next;
      state.anim = name;
    }
    // تشغيل حركة مرة واحدة والرجوع لـIdle بعد مدتها (وضع التوسيع بس)
    function playOnce(name) {
      if (!state.ready || reduced || !actions[name]) return false; // التلويح مسموح وهي في الشريط
      playAnim(name, 0.25);
      clearTimeout(waveTimer);
      var dur = actions[name].getClip().duration;
      waveTimer = setTimeout(function () {
        if (jumpT < 0) playAnim('Idle', 0.4);
      }, Math.max(600, dur * 1000 - 150));
      return true;
    }
    function waveOnce() { return playOnce('Wave'); }
    var raf = 0, lastTs = 0, lastRenderTs = 0, clock = 0;
    var jumpT = -1, jumpFromY = 0, baseScale = 1;
    var dragLean = 0, dragYaw = 0, dragging = false;

    function fail(err) {
      state.failed = true; state.mode = 'fallback';
      if (window.console && console.warn) console.warn('[mascot-3d] fallback to layered rig:', err && err.message);
      cleanup();
    }
    function cleanup() {
      state.disposed = true;
      cancelAnimationFrame(raf);
      clearTimeout(waveTimer);
      if (renderer) { try { renderer.dispose(); } catch (e) {} }
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      fab.classList.remove('has-3d');
    }

    // ميل خفيف وهي راكنة: وشها ناحية نص الشاشة كأنها بتطلّ من الجنب
    function dockYaw() { return 0.1; } // في الشريط العلوي: وشها للمستخدم بميل بسيط
    // الفانوس دايماً في الإيد اللي ناحية نص الشاشة عشان يبان في النص
    // الظاهر وهي راكنة: شمال الشاشة = إيدها الشمال، ويمينها = اليمين
    function lanternWrist() {
      return (state.side === 'right' && wristR) ? wristR : wristL;
    }

    function frame(ts) {
      if (state.disposed) return;
      raf = requestAnimationFrame(frame);
      if (document.hidden) { lastTs = ts; return; }
      // وهي راكنة ثابتة: رندر مهدّى، مفيش داعي لـ60fps أثناء القراءة
      if (state.docked && !dragging && jumpT < 0 && ts - lastRenderTs < 42) return;
      lastRenderTs = ts;
      var dt = Math.min(0.25, lastTs ? (ts - lastTs) / 1000 : 0.016);
      lastTs = ts;
      clock += dt;
      if (mixer) mixer.update(dt);
      var t = clock;

      var yaw, pitch = 0, roll = 0, lift = 0;
      if (jumpT >= 0) {
        jumpT += dt / 0.62;
        var jk = Math.min(1, jumpT);
        var je = 1 - Math.pow(1 - jk, 2);
        lift = Math.sin(jk * Math.PI) * 0.34;
        yaw = jumpFromY + je * Math.PI * 2;
        roll = Math.sin(jk * Math.PI) * 0.06;
        var squash = 1 + Math.sin(jk * Math.PI * 2) * 0.05;
        group.scale.set(baseScale / squash, baseScale * squash, baseScale / squash);
        if (jk >= 1) { jumpT = -1; group.scale.setScalar(baseScale); state.mode = state.docked ? 'docked' : 'idle'; }
      } else if (dragging) {
        lift = 0.06;
        yaw = dragYaw;
        roll = dragLean;
      } else if (state.docked) {
        // راكنة: ثبات شبه كامل، نبضة تنفس صغيرة بس (الرمش من حركة Idle)
        lift = Math.sin(t * 1.6) * 0.008;
        yaw = dockYaw();
      } else {
        // موسّعة: حركة Idle بتمايل الجسم، ولفّة خفيفة يمين وشمال
        lift = Math.sin(t * 2.0) * 0.02;
        yaw = Math.sin(t * 0.55) * 0.16 + dragYaw;
        pitch = Math.sin(t * 1.1) * 0.03;
        roll = dragLean;
      }
      group.position.y = lift;
      group.rotation.set(pitch, yaw, roll);
      state.rotationY = yaw;
      if (lantern && lanternWrist()) {
        // الفانوس بيتبع مكان الإيد اللي ناحية الشاشة بس يفضل مستقيم
        // وثابت نسبياً: تمايل خفيف جداً حوالين نقطة التعليق، مش بيلف
        // مع الجسم. باين وهي راكنة، وبيختفي بس في Dua/Thinking.
        group.updateMatrixWorld(true);
        lanternWrist().getWorldPosition(tmpV);
        var hide = state.anim === 'Dua' || state.anim === 'Thinking';
        lanternOpacity += ((hide ? 0 : 1) - lanternOpacity) * Math.min(1, dt * 5);
        lantern.visible = lanternOpacity > 0.04;
        lantern.position.set(tmpV.x + 0.035, tmpV.y - 0.015, tmpV.z + 0.07);
        lantern.rotation.set(Math.sin(t * 1.3) * 0.03, 0,
          Math.sin(t * 1.7) * 0.045 + dragLean * 0.4);
        for (var li = 0; li < lanternMats.length; li++) {
          lanternMats[li].opacity = lanternOpacity;
          lanternMats[li].emissiveIntensity =
            0.72 + Math.sin(t * 7.3) * 0.08 + Math.sin(t * 13.7) * 0.04;
        }
        if (lanternLight) {
          lanternLight.position.set(lantern.position.x,
            lantern.position.y - 0.30 * baseScale, lantern.position.z + 0.08);
        }
      }
      if (lanternLight) {
        lanternLight.intensity = (2.6 + Math.sin(t * 7.3) * 0.5 +
          Math.sin(t * 13.7) * 0.3) * lanternOpacity;
      }
      for (var i = 0; i < materials.length; i++) {
        if (materials[i].emissiveMap) {
          // الخامة كلها emissive في الموديل المريّج، فنبض خفيف جداً
          materials[i].emissiveIntensity = 1.0 + Math.sin(t * 5.1) * 0.05;
        }
      }
      renderer.render(scene, camera);
    }

    // وضعية ثابتة واحدة للي مفضّل تقليل الحركة، بتتحدّث مع الركن/التوسيع
    function renderStill() {
      if (!state.ready || !renderer) return;
      if (mixer) mixer.update(0.6); // وضعية Idle هادية، الإيد نازلة طبيعي
      group.rotation.set(0, state.docked ? dockYaw() : 0.12, 0);
      group.position.y = 0;
      if (lantern && lanternWrist()) {
        lantern.visible = true; // باين في النص الظاهر وهي راكنة كمان
        group.updateMatrixWorld(true);
        lanternWrist().getWorldPosition(tmpV);
        lantern.position.set(tmpV.x + 0.035, tmpV.y - 0.015, tmpV.z + 0.07);
      }
      if (lanternLight) lanternLight.intensity = 2.6;
      renderer.render(scene, camera);
    }

    async function init() {
      if (!window.WebGLRenderingContext) throw new Error('no WebGL');
      ensureImportMap();
      var THREE = await import('three');
      THREEref = THREE; tmpV = new THREE.Vector3();
      var gltfMod = await import('three/addons/loaders/GLTFLoader.js');
      var meshoptMod = await import('three/addons/libs/meshopt_decoder.module.js');

      renderer = new THREE.WebGLRenderer({ canvas: canvas, alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      // مقاس ثابت على المسرح الكامل مهما كانت الحاوية مقصوصة وهي راكنة
      renderer.setSize(STAGE_W, STAGE_H, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;

      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(30, STAGE_W / STAGE_H, 0.1, 50);
      camera.position.set(0, 0.06, 4.05);
      camera.lookAt(0, 0, 0);

      // إضاءة بهوية الموقع: دافئة من اليمين، سماوية من الشمال، ونور فانوس
      scene.add(new THREE.HemisphereLight(0xdfeaff, 0x2a0a45, 1.05));
      var key = new THREE.DirectionalLight(0xfff1da, 2.1);
      key.position.set(2.5, 3.5, 4); scene.add(key);
      var rim = new THREE.DirectionalLight(0x7fc4ff, 1.5);
      rim.position.set(-3, 2, -3); scene.add(rim);
      lanternLight = new THREE.PointLight(0xffb347, 0, 3.2, 1.6);
      lanternLight.position.set(0.52, -0.28, 0.55); scene.add(lanternLight);

      var loader = new gltfMod.GLTFLoader();
      loader.setMeshoptDecoder(meshoptMod.MeshoptDecoder);
      var gltf = await loader.loadAsync(MODEL_URL);
      var model = gltf.scene;
      model.traverse(function (o) {
        if (o.isMesh) {
          o.frustumCulled = false;
          if (o.material) materials.push(o.material);
        }
      });
      // تمركز وتحجيم: الموديل المجلّد حدوده بتتحسب من العظام (skinning)
      // مش من الهندسة الخام، وإلا الشخصية بتتقص من فوق
      model.updateMatrixWorld(true);
      var box = new THREE.Box3();
      var hasSkinned = false;
      model.traverse(function (o) {
        if (o.isSkinnedMesh && o.computeBoundingBox) {
          o.computeBoundingBox();
          if (o.boundingBox && !o.boundingBox.isEmpty()) {
            box.union(o.boundingBox); hasSkinned = true;
          }
        }
      });
      if (!hasSkinned || box.isEmpty()) box.setFromObject(model);
      var center = box.getCenter(new THREE.Vector3());
      var size = box.getSize(new THREE.Vector3());
      model.position.sub(center); // المحور في نص الجسم عشان اللف يبقى نضيف
      group = new THREE.Group();
      group.add(model);
      baseScale = size.y > 0 ? 1.62 / size.y : 1;
      group.scale.setScalar(baseScale);
      scene.add(group);
      model.traverse(function (o) {
        if (o.name === 'wrist_L') wristL = o;
        if (o.name === 'wrist_R') wristR = o;
      });
      // الفانوس من الموديل القديم: تحميل اختياري، فشله ما يوقعش الشخصية
      try {
        var lgltf = await loader.loadAsync(LANTERN_URL);
        lantern = lgltf.scene;
        lantern.traverse(function (o) {
          if (o.isMesh) {
            o.frustumCulled = false;
            if (o.material) {
              o.material.transparent = true;
              lanternMats.push(o.material);
            }
          }
        });
        // هندسة الفانوس طولها 0.86 وحدة (الجسم وحدتين): تحجيمه لحوالي
        // تلت طول الجسم، ومحوره عند نقطة التعليق من فوق
        lantern.scale.setScalar(baseScale * 0.88);
        lantern.visible = false; // بيظهر تدريجياً مع أول رندر
        scene.add(lantern);
        state.lantern = true;
      } catch (e) { lantern = null; state.lantern = false; }

      // الحركات الجاهزة: Idle/Wave/Walk/Jump/Dua/Thinking (مطابقة مرنة بالاسم)
      mixer = new THREE.AnimationMixer(model);
      (gltf.animations || []).forEach(function (clip) {
        var key = ['Idle', 'Wave', 'Walk', 'Jump', 'Dua', 'Thinking']
          .filter(function (n) {
            return clip.name.toLowerCase().indexOf(n.toLowerCase()) !== -1;
          })[0] || clip.name;
        if (!actions[key]) actions[key] = mixer.clipAction(clip);
      });
      state.animations = Object.keys(actions);
      if (actions.Idle) playAnim('Idle', 0);

      state.ready = true;
      state.mode = state.docked ? 'docked' : 'idle';
      fab.classList.add('has-3d');
      if (reduced) renderStill();
      else raf = requestAnimationFrame(frame); // مفيش تحية ولا مشي: راكنة وثابتة
    }

    init().catch(fail);

    return {
      state: state,
      // ai-chat بيندهها مع كل ركن/توسيع عشان الوضعية والفانوس يتظبطوا
      setBar: function (on) { this.setDocked(on, 'left'); },
      setDocked: function (on, side) {
        state.docked = !!on;
        if (side === 'left' || side === 'right') state.side = side;
        if (jumpT < 0) state.mode = state.docked ? 'docked' : 'idle';
        if (state.docked && state.anim && state.anim !== 'Idle') playAnim('Idle', 0.3);
        if (reduced) renderStill();
      },
      jump: function () {
        if (!state.ready || reduced || state.docked) return false;
        jumpFromY = state.rotationY;
        jumpT = 0; state.mode = 'jumping';
        if (!playOnce('Jump')) waveOnce(); // قفزة جاهزة، ولو مش موجودة يلوّح
        else setTimeout(function () { if (jumpT < 0) waveOnce(); }, 1250);
        return true;
      },
      setDragging: function (on, velocityX) {
        dragging = !!on;
        if (on) {
          dragYaw = Math.max(-1.1, Math.min(1.1, (velocityX || 0) * 0.09));
          dragLean = Math.max(-0.24, Math.min(0.24, (velocityX || 0) * 0.02));
        } else { dragYaw = 0; dragLean = 0; }
      },
      wave: waveOnce,
      play: playOnce,
      resume: function () { lastTs = 0; lastRenderTs = 0; },
      dispose: cleanup
    };
  }

  window.RamadanMascot3D = { mount: mount };
})();
