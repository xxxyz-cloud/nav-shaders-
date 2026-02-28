import * as THREE from "three";
import gsap from "gsap";

/* =============================================================
   SHADERS
   Upgrade: noise-wipe crossfade between images,
            stronger mid-transition distortion
============================================================= */
const vertex = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragment = /* glsl */`
  uniform float uTime;
  uniform float uOpacity;
  uniform float uTimeline;
  uniform float uBlend;       // 0 → 1: crossfade progress
  uniform sampler2D uImage1;
  uniform sampler2D uImage2;
  uniform sampler2D uImage3;
  uniform sampler2D uImage4;
  uniform int uIndex;
  uniform int uPrevIndex;
  varying vec2 vUv;
  #define NUM_OCTAVES 5

  float rand(vec2 n) {
    return fract(sin(dot(n, vec2(12.9898, 4.1414))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 ip = floor(p);
    vec2 u  = fract(p);
    u = u * u * (3.0 - 2.0 * u);
    return mix(
      mix(rand(ip),              rand(ip + vec2(1.0, 0.0)), u.x),
      mix(rand(ip + vec2(0.0,1.0)), rand(ip + vec2(1.0,1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 x) {
    float v = 0.0, a = 0.5;
    vec2 shift = vec2(100.0);
    mat2 rot = mat2(cos(0.5), sin(0.5), -sin(0.5), cos(0.5));
    for (int i = 0; i < NUM_OCTAVES; ++i) {
      v += a * noise(x);
      x  = rot * x * 2.0 + shift;
      a *= 0.5;
    }
    return v;
  }

  vec4 getImage(int idx, vec2 uv) {
    if (idx == 0) return texture2D(uImage1, uv);
    if (idx == 1) return texture2D(uImage2, uv);
    if (idx == 2) return texture2D(uImage3, uv);
    return texture2D(uImage4, uv);
  }

  void main() {
    vec2 uv = vUv;
    uv -= 0.5;

    float wave  = fbm(3.5 * uv + uTime / 3.0);
    // Swell distortion at peak of crossfade
    float swell = sin(uBlend * 3.14159) * 0.22;
    float str   = smoothstep(0.0, 1.0, uTimeline) - smoothstep(2.0, 3.0, uTimeline);
    float distort = mix(1.0, 1.18 + str, wave + swell);

    uv *= distort;
    uv += 0.5;

    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;

    vec4 cA = getImage(uPrevIndex, uv);
    vec4 cB = getImage(uIndex,     uv);

    // Turbulent noise-wipe transition
    // n is the per-pixel threshold; uBlend sweeps through it 0→1
    float n    = noise(uv * 4.5 + uTime * 0.25);
    float wipe = smoothstep(n - 0.28, n + 0.28, uBlend);
    vec4 color = mix(cA, cB, wipe);

    gl_FragColor = vec4(color.rgb, color.a * uOpacity);
  }
`;

/* =============================================================
   CURSOR — magnetic, morphs to "view" ring on hover
============================================================= */
class Cursor {
  constructor() {
    this.el    = document.querySelector('.cursor');
    this.dot   = document.querySelector('.cursor-dot');
    this.ring  = document.querySelector('.cursor-ring');
    this.label = document.querySelector('.cursor-text');

    this.mx = window.innerWidth  / 2;
    this.my = window.innerHeight / 2;
    this.rx = this.mx;
    this.ry = this.my;

    document.addEventListener('mousemove', e => {
      this.mx = e.clientX;
      this.my = e.clientY;
    });

    this._tick();
  }

  _tick() {
    // Dot → instant
    this.dot.style.left   = `${this.mx}px`;
    this.dot.style.top    = `${this.my}px`;
    this.label.style.left = `${this.mx}px`;
    this.label.style.top  = `${this.my}px`;

    // Ring → lagged follow
    this.rx += (this.mx - this.rx) * 0.1;
    this.ry += (this.my - this.ry) * 0.1;
    this.ring.style.left = `${this.rx}px`;
    this.ring.style.top  = `${this.ry}px`;

    requestAnimationFrame(() => this._tick());
  }

  hover(on) {
    this.el.classList.toggle('is-hovering', on);
  }
}

/* =============================================================
   MAIN SCENE
============================================================= */
class Site {
  constructor({ dom }) {
    this.time      = 0;
    this.container = dom;
    this.W = window.innerWidth;
    this.H = window.innerHeight;

    this.images    = [...document.querySelectorAll('.images img')];
    this.items     = [...document.querySelectorAll('.menu-item')];
    this.imageStore = [];
    this.textures   = [];
    this.mesh = null;

    this.mouse    = { x: 0, y: 0, tx: 0, ty: 0 };
    this.curIdx   = -1;
    this.prevIdx  = 0;

    // Sub-components
    this.cursor       = new Cursor();
    this.bloom        = document.querySelector('.bg-bloom');
    this.counterCur   = document.querySelector('.counter-cur');
    this.caption      = document.querySelector('.image-caption');
    this.captionInner = document.querySelector('.caption-inner');

    // Three.js
    this.scene    = new THREE.Scene();
    this.camera   = new THREE.PerspectiveCamera(75, this.W / this.H, 100, 2000);
    this.camera.position.z = 200;
    this.camera.fov = 2 * Math.atan(this.H / 2 / 200) * (180 / Math.PI);
    this.camera.updateProjectionMatrix();

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(this.W, this.H);
    this.container.appendChild(this.renderer.domElement);

    this._setupResize();
    this._setupMouse();
    this._splitChars();

    // Wait for images, then boot
    Promise.all(
      this.images.map(img =>
        img.complete ? Promise.resolve() : new Promise(r => img.addEventListener('load', r))
      )
    ).then(() => {
      this._addImages();
      this._setPosition();
      this._addHover();
      this._render();
    });
  }

  /* -----------------------------------------------------------
     Split text into <span class="ch"> for stagger animation
  ----------------------------------------------------------- */
  _splitChars() {
    this.items.forEach(item => {
      const labelEl = item.querySelector('.label');
      if (!labelEl) return;
      const text = labelEl.textContent;
      labelEl.innerHTML = [...text].map((c, i) =>
        c === ' '
          ? ' '
          : `<span class="ch" style="--ci:${i}">${c}</span>`
      ).join('');
    });
  }

  /* -----------------------------------------------------------
     Build Three.js geometry + ShaderMaterial
  ----------------------------------------------------------- */
  _addImages() {
    const loader   = new THREE.TextureLoader();
    this.textures  = this.images.map(img => loader.load(img.src));

    const ref    = this.images[0];
    const bounds = ref.getBoundingClientRect();
    const geo    = new THREE.PlaneGeometry(bounds.width, bounds.height);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime:      { value: 0 },
        uTimeline:  { value: 0.2 },
        uOpacity:   { value: 0 },
        uBlend:     { value: 1 },
        uIndex:     { value: 0 },
        uPrevIndex: { value: 0 },
        uImage1:    { value: this.textures[0] },
        uImage2:    { value: this.textures[1] },
        uImage3:    { value: this.textures[2] },
        uImage4:    { value: this.textures[3] },
      },
      vertexShader:   vertex,
      fragmentShader: fragment,
      transparent:    true,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.scene.add(this.mesh);
    this.imageStore.push({ img: ref, mesh: this.mesh });
  }

  /* -----------------------------------------------------------
     Hover interactions
  ----------------------------------------------------------- */
  _addHover() {
    this.items.forEach((item, idx) => {
      const color = item.dataset.color || '#fff';
      const title = this.images[idx]?.dataset?.title || '';
      item.style.setProperty('--item-clr', color);

      item.addEventListener('mouseenter', () => {
        this.cursor.hover(true);

        // Bloom
        this.bloom.style.setProperty('--bloom-color', color);
        this.bloom.classList.add('visible');

        // Counter
        this.counterCur.textContent = String(idx + 1).padStart(2, '0');
        this._animateCounter();

        // Caption
        this.captionInner.textContent = title;
        this.caption.classList.add('visible');

        // Image crossfade
        if (this.curIdx !== idx) {
          const isFirst = this.curIdx < 0;
          this.prevIdx = isFirst ? idx : this.curIdx;
          this.curIdx  = idx;

          this.material.uniforms.uPrevIndex.value = this.prevIdx;
          this.material.uniforms.uIndex.value     = idx;

          // First ever hover: skip wipe, jump straight to full new image
          if (isFirst) {
            this.material.uniforms.uBlend.value = 1;
          } else {
            this.material.uniforms.uBlend.value = 0;
            gsap.killTweensOf(this.material.uniforms.uBlend);
            gsap.to(this.material.uniforms.uBlend, {
              value: 1,
              duration: 0.85,
              ease: 'power2.inOut',
            });
          }
        }

        // Fade in canvas
        gsap.killTweensOf(this.material.uniforms.uOpacity);
        gsap.to(this.material.uniforms.uOpacity, {
          value: 1, duration: 0.55, ease: 'power2.out',
        });
      });

      item.addEventListener('mouseleave', () => {
        this.cursor.hover(false);
        this.bloom.classList.remove('visible');
        this.caption.classList.remove('visible');

        gsap.killTweensOf(this.material.uniforms.uOpacity);
        gsap.to(this.material.uniforms.uOpacity, {
          value: 0, duration: 0.5, ease: 'power2.out',
        });
      });
    });
  }

  _animateCounter() {
    gsap.fromTo(
      this.counterCur,
      { y: -14, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.45, ease: 'power3.out' }
    );
  }

  /* -----------------------------------------------------------
     Mouse tracking (for parallax)
  ----------------------------------------------------------- */
  _setupMouse() {
    document.addEventListener('mousemove', e => {
      this.mouse.tx = (e.clientX / this.W - 0.5) * 2;
      this.mouse.ty = -(e.clientY / this.H - 0.5) * 2;
    });
  }

  /* -----------------------------------------------------------
     Resize
  ----------------------------------------------------------- */
  _setupResize() {
    window.addEventListener('resize', () => {
      this.W = window.innerWidth;
      this.H = window.innerHeight;
      this.renderer.setSize(this.W, this.H);
      this.camera.aspect = this.W / this.H;
      this.camera.fov    = 2 * Math.atan(this.H / 2 / 200) * (180 / Math.PI);
      this.camera.updateProjectionMatrix();
      this._setPosition();
    });
  }

  /* -----------------------------------------------------------
     Position mesh over the hidden <img> element
     + apply mouse parallax offset
  ----------------------------------------------------------- */
  _setPosition() {
    this.imageStore.forEach(({ img, mesh }) => {
      const b = img.getBoundingClientRect();
      mesh.position.y = -b.top  + this.H / 2 - b.height / 2;
      mesh.position.x =  b.left - this.W / 2 + b.width  / 2;

      // Parallax
      mesh.position.x += this.mouse.x * 18;
      mesh.position.y += this.mouse.y * 12;
    });
  }

  /* -----------------------------------------------------------
     Render loop
  ----------------------------------------------------------- */
  _render() {
    this.time += 0.05;

    // Smooth mouse
    this.mouse.x += (this.mouse.tx - this.mouse.x) * 0.055;
    this.mouse.y += (this.mouse.ty - this.mouse.y) * 0.055;

    this._setPosition();
    this.material.uniforms.uTime.value = this.time;
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(() => this._render());
  }
}

new Site({ dom: document.querySelector('.canvas') });