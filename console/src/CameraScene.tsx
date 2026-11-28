import type { SceneKind } from "./types";

export function CameraScene({ kind, id }: { kind: SceneKind; id: number }) {
  const sky = `sky-${id}`;
  const wall = `wall-${id}`;
  const floor = `floor-${id}`;
  const common = {
    viewBox: "0 0 640 360",
    preserveAspectRatio: "xMidYMid slice",
    "aria-hidden": true,
    focusable: false,
  } as const;

  const defs = (
    <defs>
      <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#29423e" />
        <stop offset="1" stopColor="#0e1715" />
      </linearGradient>
      <linearGradient id={wall} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor="#c4c0ad" />
        <stop offset="1" stopColor="#6e766b" />
      </linearGradient>
      <linearGradient id={floor} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#42433d" />
        <stop offset="1" stopColor="#181b19" />
      </linearGradient>
    </defs>
  );

  let art = null;
  if (kind === "door") {
    art = (
      <>
        <rect width="640" height="360" fill={`url(#${sky})`} />
        <circle cx="542" cy="66" r="26" fill="#d9d2a2" opacity=".42" />
        <path d="M0 260 180 160l190 90 270-140v250H0Z" fill="#1b302b" />
        <rect x="112" y="94" width="416" height="266" fill={`url(#${wall})`} />
        <path d="m82 106 238-84 238 84" fill="#343d38" />
        <rect x="270" y="158" width="112" height="202" rx="3" fill="#29302c" />
        <rect x="284" y="174" width="84" height="186" fill="#536056" />
        <circle cx="352" cy="269" r="5" fill="#d4c991" />
        <rect x="146" y="160" width="88" height="92" fill="#243b38" />
        <path d="M190 160v92M146 206h88" stroke="#8c9b91" strokeWidth="6" />
        <path d="M420 172h68v80h-68z" fill="#30443e" />
        <rect y="330" width="640" height="30" fill={`url(#${floor})`} />
      </>
    );
  } else if (kind === "garage") {
    art = (
      <>
        <rect width="640" height="360" fill="#1d2725" />
        <path d="M0 0h640v238H0z" fill="#303b37" />
        <path d="M70 238V70h500v168" fill="#46514b" />
        <path d="M92 90h456v145H92z" fill="#151b19" />
        <path d="M92 140h456M92 190h456" stroke="#343d38" strokeWidth="7" />
        <path d="M105 248h430" stroke="#d0bd79" strokeWidth="8" strokeDasharray="34 24" />
        <ellipse cx="326" cy="287" rx="173" ry="23" fill="#0c0f0e" opacity=".7" />
        <path d="M170 263c8-37 31-64 74-77l31-47h82l36 55c32 13 51 40 60 69Z" fill="#7c8b83" />
        <path d="m270 150-24 44h104l-19-44Z" fill="#1e302d" />
        <path d="M350 150h31l31 44H355Z" fill="#1e302d" />
        <circle cx="229" cy="270" r="35" fill="#141817" />
        <circle cx="229" cy="270" r="17" fill="#69736c" />
        <circle cx="440" cy="270" r="35" fill="#141817" />
        <circle cx="440" cy="270" r="17" fill="#69736c" />
        <rect x="176" y="234" width="40" height="12" rx="5" fill="#e6d68c" />
        <rect x="453" y="234" width="32" height="12" rx="5" fill="#d66b5f" />
      </>
    );
  } else if (kind === "yard") {
    art = (
      <>
        <rect width="640" height="360" fill={`url(#${sky})`} />
        <path d="M0 210c100-40 190-26 280 12s210 36 360-20v158H0Z" fill="#2a4434" />
        <path d="M0 280c160-22 310 30 640-6v86H0Z" fill="#36563b" />
        <path d="M220 360 305 196h68l113 164Z" fill="#8b8972" />
        <path
          d="M0 174h640M0 218h640M76 160v98m128-98v98m120-98v98m126-98v98m116-98v98"
          stroke="#657066"
          strokeWidth="8"
        />
        <path d="M520 80v235" stroke="#403a2e" strokeWidth="18" />
        <circle cx="520" cy="70" r="72" fill="#31513b" />
        <circle cx="475" cy="100" r="48" fill="#3a6144" />
        <circle cx="565" cy="112" r="50" fill="#2b4935" />
      </>
    );
  } else {
    art = (
      <>
        <rect width="640" height="360" fill="#b7b09a" />
        <path d="M0 275h640v85H0z" fill={`url(#${floor})`} />
        <rect x="74" y="76" width="188" height="134" fill="#364943" />
        <path d="M168 76v134M74 143h188" stroke="#aaa88f" strokeWidth="9" />
        <rect x="340" y="115" width="220" height="132" rx="4" fill="#665f50" />
        <rect x="353" y="128" width="194" height="105" rx="3" fill="#c4b998" />
        <path d="M365 142c40 14 48 52 82 55 27 3 44-14 72-10v32H365Z" fill="#8f9a7c" />
        <path d="M165 270h330" stroke="#5c5141" strokeWidth="14" />
        <path d="M188 270v60m284-60v60" stroke="#5c5141" strokeWidth="12" />
        <path d="M220 268c0-30 36-52 88-52s92 22 92 52" fill="none" stroke="#8b806b" strokeWidth="12" />
        <rect x="212" y="246" width="180" height="24" rx="10" fill="#d2c9a9" />
      </>
    );
  }

  return (
    <svg className="camera-scene" {...common}>
      {defs}
      {art}
      <rect x="12" y="12" width="88" height="28" rx="14" fill="rgba(0,0,0,.55)" />
      <text x="28" y="31" fill="#fff" fontSize="13" fontFamily="system-ui">
        QS LIVE
      </text>
    </svg>
  );
}
