// Vector artwork stays sharp at Windows display scaling and has no external assets.
export function DriveIllustration() {
  return <svg className="overview-art" viewBox="0 0 320 260" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="drive-side">
        <stop stopColor="#a6afff"/><stop offset=".08" stopColor="#858afa" />
        <stop offset=".49" stopColor="#5d5cde"/><stop offset=".54" stopColor="#5146cc" />
        <stop offset=".95" stopColor="#645ce7"/><stop offset="1" stopColor="#938df8"/>
      </linearGradient>
      <linearGradient id="drive-face" x2=".8" y2=".8">
        <stop stopColor="white" /><stop offset=".43" stopColor="#d7dcff" /><stop offset="1" stopColor="#9296fa" />
      </linearGradient>
      <linearGradient id="drive-rim" x2=".22" y2="1">
        <stop stopColor="#fff" /><stop offset=".55" stopColor="#eff7ff" /><stop offset="1" stopColor="#c1c5ff" />
      </linearGradient>
      <linearGradient id="drive-shield" x1=".1" y1="0" x2=".9" y2="1">
        <stop stopColor="#a5bcff" /><stop offset=".38" stopColor="#7b80ff" /><stop offset=".75" stopColor="#6252eb" /><stop offset="1" stopColor="#3930bf" />
      </linearGradient>
      <linearGradient id="drive-glass" x2="0" y2="1">
        <stop stopColor="white" stopOpacity=".88" /><stop offset="1" stopColor="white" stopOpacity=".04" />
      </linearGradient>
      <linearGradient id="drive-check" x1="0" y1="0" x2=".3" y2="1">
        <stop stopColor="#fff" /><stop offset="1" stopColor="#ebedff" />
      </linearGradient>
      <filter id="drive-blur" x="-50%" y="-100%" width="200%" height="300%">
        <feGaussianBlur stdDeviation="10"/>
      </filter>
      <filter id="drive-glow" x="-50%" y="-100%" width="200%" height="300%">
        <feGaussianBlur stdDeviation="3"/>
      </filter>
      <path id="drive-top" d="M65 149 145 110Q157 104 170 109L256 141Q271 147 257 155L173 199Q160 206 147 200L65 163Q50 156 65 149Z" />
      <g id="drive-slab">
        <path d="M58 156V173Q58 178 67 182L147 218Q160 224 174 217L257 173Q264 169 264 164V148L166 182Z" fill="url(#drive-side)" />
        <use href="#drive-top" fill="url(#drive-face)" stroke="#eef1ff" strokeWidth="1.6" />
        <path d="M147 203Q158 208 174 201L255 159" fill="none" stroke="#b8baff" opacity=".55"/>
        <path d="m185 202 19-10" stroke="#98f5ff" strokeWidth="4" strokeLinecap="round" />
        <path d="m185 202 19-10" stroke="#aaf5ff" strokeWidth="6" opacity=".8" strokeLinecap="round" filter="url(#drive-glow)" />
        <path d="m76 177 4 2m6 2 4 2m6 2 4 2" stroke="#4042bd" strokeWidth="3" strokeLinecap="round" />
      </g>
      <path id="drive-crest" d="M153 31Q160 26 167 31Q188 46 209 48Q218 49 218 59L217 91C216 129 192 154 167 168Q160 172 153 168C127 154 103 129 102 91L101 59Q101 49 111 48Q133 45 153 31Z"/>
      <path id="drive-star" d="M0-12Q1-1 10 0Q1 1 0 12Q-1 1-10 0Q-1-1 0-12"/>
    </defs>
    <g fill="none" stroke="#fff" opacity=".54" strokeWidth="1.1">
      <ellipse cx="160" cy="144" rx="150" ry="69" transform="rotate(-19 160 144)" />
      <ellipse cx="160" cy="144" rx="178" ry="90" transform="rotate(-19 160 144)" opacity=".55"/>
    </g>
    <ellipse cx="164" cy="205" rx="91" ry="24" fill="#5046d8" opacity=".27" filter="url(#drive-blur)" />
    <use href="#drive-slab" y="9" />
    <use href="#drive-top" y="7" fill="#635ee6" opacity=".55" filter="url(#drive-glow)"/>
    <use href="#drive-slab" y="-15" />
    <use href="#drive-top" y="-15" fill="url(#drive-rim)" />
    <use href="#drive-top" transform="translate(25 9) scale(.84)" fill="#cad2ff" stroke="#fff" strokeWidth="2" />
    <ellipse cx="159" cy="143" rx="45" ry="16" fill="#3321b8" opacity=".4" filter="url(#drive-blur)" />
    <g transform="translate(8 -7) skewY(-3) rotate(6 160 100)">
      <use href="#drive-crest" x="-9" y="2" fill="url(#drive-side)" stroke="#c1c8ff" strokeWidth="1.6" />
      <use href="#drive-crest" fill="url(#drive-shield)" stroke="url(#drive-rim)" strokeWidth="3" />
      <use href="#drive-crest" transform="translate(16 10) scale(.9)" fill="none" stroke="url(#drive-glass)" strokeWidth="1.6" />
      <path d="M158 35Q137 49 111 53Q105 53 105 61L106 89Q106 100 109 108Q159 84 206 52Q184 52 163 35Z" fill="url(#drive-glass)" opacity=".32" />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="13">
        <path d="m134 101 17 17 35-43" stroke="#382dd0" filter="url(#drive-glow)" opacity=".6"/>
        <path d="m134 97 17 17 35-43" stroke="url(#drive-check)"/>
      </g>
    </g>
    <g fill="#fff">
      <use href="#drive-star" transform="translate(61 85) scale(.97)" />
      <use href="#drive-star" transform="translate(259 50) scale(1.25)" />
      <use href="#drive-star" transform="translate(269 191) scale(.64)" />
      <circle cx="244" cy="30" r="3" /><circle cx="36" cy="165" r="3.4" />
    </g>
    <circle cx="251" cy="89" r="6" fill="url(#drive-shield)"/>
    <circle cx="88" cy="55" r="4" fill="#8d95fb"/>
    <circle cx="55" cy="212" r="5" fill="url(#drive-shield)" opacity=".65"/>
  </svg>;
}
