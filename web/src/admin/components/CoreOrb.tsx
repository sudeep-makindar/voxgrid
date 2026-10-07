import { useEffect, useRef } from 'react';
import { meters } from '../audio/meters';

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAG = `
precision mediump float;
uniform vec2 res; uniform float t; uniform float level; uniform float bass; uniform float onair;
uniform vec3 c1; uniform vec3 c2;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), u.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), u.x), u.y); }
float fbm(vec2 p){ float v=0.0, a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }
void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5*res) / min(res.x, res.y);
  float r = length(uv);
  float a = atan(uv.y, uv.x);
  float n = fbm(vec2(a*1.6 + t*0.15, r*5.0 - t*(0.5 + level*2.0)));
  float pulse = onair * (0.5 + 0.5*sin(t*6.0));
  float radius = 0.2 + level*0.16 + bass*0.06 + pulse*0.015;
  float edge = radius + (n - 0.5)*0.08*(0.5 + level*2.5);
  float core = smoothstep(edge, edge - 0.14, r);
  float rim = 0.012 / (abs(r - edge) + 0.012);
  float halo = exp(-max(r - edge, 0.0) * (7.0 - level*3.0));
  vec3 col = mix(c1, c2, clamp(n*1.2 + 0.25*sin(a*3.0 + t*0.7), 0.0, 1.0));
  vec3 hot = mix(vec3(1.0, 0.17, 0.42), vec3(1.0, 0.17, 0.84), 0.5 + 0.5*sin(t*2.0 + a));
  col = mix(col, hot, onair*0.85);
  vec3 c = col*core*(0.35 + n*0.9) + col*rim*0.28 + col*halo*0.22*(0.6 + level*1.5);
  // swirl highlight inside the core
  c += vec3(1.0)*core*pow(n, 3.0)*0.35;
  float ring1 = smoothstep(0.003, 0.0, abs(r - (0.43 + 0.01*sin(t*0.8))));
  float ring2 = smoothstep(0.002, 0.0, abs(r - 0.47)) * step(0.5, fract(a*10.0/6.2831 + t*0.05));
  c += col*(ring1*0.45 + ring2*0.3)*(0.4 + level);
  float alpha = clamp(max(core, max(rim*0.5, halo*0.6)) + ring1*0.4 + ring2*0.3, 0.0, 1.0);
  gl_FragColor = vec4(c, alpha);
}`;

function hexToRgb(hex: string): [number, number, number] {
  const m = hex.trim().match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
  if (!m) return [0.13, 0.9, 1];
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255];
}

export function CoreOrb({ onAir, className = '' }: { onAir: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const onAirRef = useRef(onAir);
  onAirRef.current = onAir;

  useEffect(() => {
    const canvas = ref.current!;
    const gl = canvas.getContext('webgl', { premultipliedAlpha: false, alpha: true, antialias: true });
    let raf = 0;
    const freq = new Uint8Array(1024);
    let lvl = 0;
    let bassS = 0;
    let air = 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = () => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, r.width * dpr);
      canvas.height = Math.max(1, r.height * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const sample = () => {
      const m = meters.get('master');
      const mic = meters.get('mic');
      const target = Math.min(1, Math.max(m.rms * 3, mic.rms * 2 * (onAirRef.current ? 1 : 0.25)));
      lvl += (target - lvl) * 0.2;
      const a = meters.analyser('master');
      let b = 0;
      if (a) {
        a.getByteFrequencyData(freq.subarray(0, a.frequencyBinCount) as Uint8Array<ArrayBuffer>);
        for (let i = 1; i < 8; i++) b += freq[i]!;
        b /= 7 * 255;
      }
      bassS += (b - bassS) * 0.25;
      air += ((onAirRef.current ? 1 : 0) - air) * 0.08;
    };

    if (!gl) {
      // 2D fallback
      const ctx = canvas.getContext('2d')!;
      const loop = (t: number) => {
        sample();
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        const r = Math.min(w, h) * (0.2 + lvl * 0.15);
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, r * 2);
        g.addColorStop(0, air > 0.5 ? '#ff2b6a' : '#22e5ff');
        g.addColorStop(0.5, '#8b5cf655');
        g.addColorStop(1, 'transparent');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, r * 2 * (1 + Math.sin(t / 500) * 0.02), 0, Math.PI * 2);
        ctx.fill();
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
      return () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
      };
    }

    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = u('res');
    const uT = u('t');
    const uLevel = u('level');
    const uBass = u('bass');
    const uOn = u('onair');
    const uC1 = u('c1');
    const uC2 = u('c2');

    const start = performance.now();
    const loop = (now: number) => {
      if (document.visibilityState === 'visible') {
        sample();
        const cs = getComputedStyle(document.documentElement);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uT, reduced ? 0 : (now - start) / 1000);
        gl.uniform1f(uLevel, lvl);
        gl.uniform1f(uBass, bassS);
        gl.uniform1f(uOn, air);
        gl.uniform3fv(uC1, hexToRgb(cs.getPropertyValue('--accent')));
        gl.uniform3fv(uC2, hexToRgb(cs.getPropertyValue('--violet')));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
