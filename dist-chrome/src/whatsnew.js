(()=>{"use strict";var e,r,t,o={761:(e,r,t)=>{var o=t(893),a=t(294),n=t(206),d=t(745),i=t(917);const s={sm:"4px",md:"6px",lg:"8px",pill:"999px"},c={xs:"4px",sm:"8px",md:"12px",lg:"16px",xl:"24px"},l={body:'-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',mono:"ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"},m=i.iv`
    :root {
        /* Backgrounds */
        --bg-primary: #1a1b1e;
        --bg-surface: #25262b;
        --bg-surface-hover: #2c2d33;

        /* Text */
        --text-primary: #e0e0e0;
        --text-secondary: #909296;
        --text-muted: #606368;
        --text-on-accent: #ffffff;

        /* Accent / brand */
        --accent: #e03e3e;
        --accent-hover: #e85555;

        /* Links */
        --link: #74b3e0;
        --link-hover: #9ac8eb;

        /* Semantic */
        --author: #6a98af;

        /* Removed / deleted indicators */
        --removed-bg: rgba(99, 54, 54, 1);
        --removed-border: #e03e3e;
        --removed-text: #ffffff;
        --deleted-bg: rgba(33, 77, 149, 1);
        --deleted-border: #4c6ef5;
        --deleted-text: #ffffff;
        --approved-bg: rgba(46, 160, 67, 0.22);
        --approved-border: #2ea043;
        --locked-bg: rgba(255, 214, 53, 0.22);
        --locked-border: #ffd635;

        /* Borders & surfaces */
        --border: #373a40;
        --border-light: #4a4e54;
        --note-bg: #264d73;
        --code-bg: rgba(42, 51, 64, 1);
        --code-border: rgba(88, 105, 123, 1);

        /* UI elements */
        --button-bg: #373a40;
        --button-text: #e0e0e0;
        --input-bg: #25262b;
        --input-border: #373a40;
        --input-focus: #74b3e0;

        color-scheme: dark;
    }

    :root[data-theme='light'] {
        --bg-primary: #ffffff;
        --bg-surface: #f1f3f5;
        --bg-surface-hover: #e9ecef;

        --text-primary: #1a1b1e;
        --text-secondary: #495057;
        --text-muted: #868e96;
        --text-on-accent: #ffffff;

        --accent: #c92a2a;
        --accent-hover: #e03131;

        --link: #1971c2;
        --link-hover: #1c7ed6;

        --author: #3a6f8a;

        --removed-bg: rgba(255, 230, 230, 1);
        --removed-border: #c92a2a;
        --removed-text: #9b1c1c;
        --deleted-bg: rgba(219, 234, 254, 1);
        --deleted-border: #1971c2;
        --deleted-text: #1c4f8a;
        --approved-bg: rgba(43, 138, 62, 0.12);
        --approved-border: #2b8a3e;
        --locked-bg: rgba(255, 214, 53, 0.28);
        --locked-border: #d4a017;

        --border: #dee2e6;
        --border-light: #ced4da;
        --note-bg: #e7f5ff;
        --code-bg: #f1f3f5;
        --code-border: #dee2e6;

        --button-bg: #e9ecef;
        --button-text: #1a1b1e;
        --input-bg: #ffffff;
        --input-border: #ced4da;
        --input-focus: #1971c2;

        color-scheme: light;
    }
`,b=i.iv`
    html,
    body {
        margin: 0;
        background: var(--bg-primary);
        color: var(--text-primary);
        font-family: ${l.body};
        font-size: 14px;
        line-height: 1.45;
    }
    *,
    *::before,
    *::after {
        box-sizing: border-box;
    }

    a {
        color: var(--link);
        text-decoration: none;
    }
    a:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }

    hr {
        border: 0;
        border-top: 1px solid var(--border);
        margin: ${c.md} 0;
    }

    h1,
    h2,
    h3,
    h4 {
        color: var(--text-primary);
    }
    h1 {
        font-size: 22px;
        margin: 0 0 ${c.lg} 0;
    }
    h2 {
        font-size: 18px;
        margin: 0 0 ${c.md} 0;
    }
    h3 {
        font-size: 16px;
        margin: 0 0 ${c.sm} 0;
    }

    button {
        font-family: inherit;
        font-size: inherit;
    }

    input[type='text'],
    input[type='number'],
    select,
    textarea {
        background: var(--input-bg);
        color: var(--text-primary);
        border: 1px solid var(--input-border);
        border-radius: ${s.sm};
        padding: 6px 8px;
        font-family: inherit;
        font-size: inherit;
        outline: none;
        &:focus {
            border-color: var(--input-focus);
        }
    }

    input[type='checkbox'] {
        accent-color: var(--link);
    }
`,p=i.iv`
    .md-body {
        word-break: break-word;
        color: var(--text-primary);
    }
    .md-body p {
        margin: 0.5em 0;
        line-height: 1.45;
    }
    .md-body a {
        color: var(--link);
    }
    .md-body a:hover {
        color: var(--link-hover);
    }
    .md-body ul,
    .md-body ol {
        margin: 0.5em 0;
        padding-left: 1.5em;
    }
    .md-body li {
        margin: 0.2em 0;
    }
    .md-body blockquote {
        border-left: 3px solid var(--border-light);
        color: var(--text-secondary);
        padding-left: 10px;
        margin: 0.5em 0;
    }
    .md-body pre {
        margin: 0.5em 0;
        padding: 8px 10px;
        overflow: auto;
        border: 1px solid var(--code-border);
        background: var(--code-bg);
        border-radius: ${s.md};
    }
    .md-body code {
        background: var(--code-bg);
        border: 1px solid var(--code-border);
        border-radius: 3px;
        padding: 0 4px;
        font-family: ${l.mono};
        font-size: 0.92em;
    }
    .md-body pre code {
        background: transparent;
        border: 0;
        padding: 0;
        display: block;
        white-space: pre;
    }
    .md-body h1,
    .md-body h2,
    .md-body h3,
    .md-body h4 {
        margin: 0.6em 0 0.3em 0;
    }
    .md-body > *:first-of-type {
        margin-top: 0;
    }
    .md-body > *:last-child {
        margin-bottom: 0;
    }
`,u="ui_theme";function g(e){document.documentElement.setAttribute("data-theme",function(e){return"auto"===e?window.matchMedia?.("(prefers-color-scheme: light)").matches?"light":"dark":e}(e))}function v(){return(0,a.useEffect)((()=>{try{chrome.storage.local.get([u],(e=>{g(e?.[u]||"auto")}))}catch{g("auto")}const e=window.matchMedia?.("(prefers-color-scheme: light)"),r=()=>{try{chrome.storage.local.get([u],(e=>{"auto"===(e?.[u]||"auto")&&g("auto")}))}catch(e){}};e?.addEventListener?.("change",r);const t=(e,r)=>{"local"===r&&e[u]&&g(e[u].newValue||"auto")};return chrome.storage.onChanged.addListener(t),()=>{e?.removeEventListener?.("change",r),chrome.storage.onChanged.removeListener(t)}}),[]),(0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)(i.xB,{styles:m}),(0,o.jsx)(i.xB,{styles:b}),(0,o.jsx)(i.xB,{styles:p})]})}const h=new Map,f=(e,r,t)=>new Promise(((o,a)=>{const n=()=>{const e=Promise.resolve().then(r);let t;e.then(o,a);const n=new Promise((e=>t=setTimeout(e,1e4)));return Promise.race([e.then((()=>{}),(()=>{})),n]).finally((()=>clearTimeout(t)))},d=globalThis.navigator?.locks;if(d?.request)return void d.request(`reveddit:${e}`,{mode:t},n).catch(a);const i=h.get(e)??Promise.resolve();if("shared"===t)return void i.then(n);const s=i.then(n);h.set(e,s),s.then((()=>{h.get(e)===s&&h.delete(e)}))}));var x=t(150),y=t.n(x);const k=(e,r,t=(e=>e))=>y().storage.local.get({[e]:r}).then((o=>t(o[e]||r))),w=(e,r,t)=>f(e,(async()=>{const o=await k(e,r);await y().storage.local.set({[e]:t(o)??o})}),"exclusive"),j="personal_archive",$=[7,30,90],_={on:!1,days:30,resetAt:0},O=e=>({on:!0===e?.on,days:$.includes(e?.days)?e.days:_.days,resetAt:Number(e?.resetAt)||0}),Z=()=>k(j,_,O),S=e=>w(j,_,(r=>{const t=O(r),o=!1===e.on&&t.on||e.cleared;return O({...t,..."on"in e&&{on:e.on},..."days"in e&&{days:e.days},...o&&{resetAt:Date.now()}})})),z="When a moderator removes a comment you read on a Reddit thread, your copy shows in its place on new reddit, marked as yours. Copies are kept only in this browser, and you can clear them in options.";new Set(["cycle","auth","feed","ratelimit","news","ui"]);new Set;const A={tokenFields:["jsc_token","token"],solutionRegex:'await\\(async e=>e\\+e\\)\\("([^"]*)"\\)'};const P={commentIdAttributes:["thingId","thing-id"],postIdAttributes:["id"],postBannerSlots:["post-removed-banner"],commentButtonSlots:["comment-share"],postButtonSlots:["action-row-whitespace"],commentTextSlots:["comment"],authorDeletedAttributes:["is-comment-deleted"],commentPostAttributes:["postId"],commentPermalinkAttributes:["permalink"]},T={commentIdAttributes:"comment_id_attributes",postIdAttributes:"post_id_attributes",postBannerSlots:"post_banner_slots",commentButtonSlots:"comment_button_slots",postButtonSlots:"post_button_slots",commentTextSlots:"comment_text_slots",authorDeletedAttributes:"author_deleted_attributes",commentPostAttributes:"comment_post_attributes",commentPermalinkAttributes:"comment_permalink_attributes"},B=Object.keys(T),M=e=>Object.fromEntries(B.map((r=>{const t=e[r]||[];return[r,[...t,...P[r].filter((e=>!t.includes(e)))]]})));M({});const E={paths:["/login","/account/login","/register","/account/register"],markers:[]};new Set([429]);const I=()=>{try{return!!globalThis.chrome?.extension?.inIncognitoContext}catch{return!1}};Promise.resolve();const C=n.Z.a`
    color: var(--link);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,F=(n.Z.a`
    color: var(--text-secondary);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,n.Z.button`
    display: block;
    width: 100%;
    margin-top: 6px;
    padding: 8px 10px;
    background: var(--accent);
    color: var(--text-on-accent);
    border: 0;
    border-radius: ${s.md};
    cursor: pointer;
    font-size: 0.95em;
    font-weight: 600;
    transition: background 0.15s ease;
    &:hover {
        background: var(--accent-hover);
    }
    &:disabled {
        background: var(--button-bg);
        color: var(--text-muted);
        cursor: wait;
    }
`),R=((0,n.Z)(F)`
    background: transparent;
    color: var(--text-primary);
    border: 1px solid var(--border-light);
    &:hover {
        background: var(--bg-surface-hover);
    }
`,n.Z.button`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: ${s.md};
    font-size: 0.92em;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition:
        background 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease;
    ${e=>{switch(e.variant){case"secondary":return i.iv`
                    background: var(--button-bg);
                    color: var(--button-text);
                    border-color: var(--border);
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;case"ghost":return i.iv`
                    background: transparent;
                    color: var(--link);
                    border-color: transparent;
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;default:return i.iv`
                    background: var(--accent);
                    color: var(--text-on-accent);
                    border-color: var(--accent);
                    &:hover {
                        background: var(--accent-hover);
                        border-color: var(--accent-hover);
                    }
                `}}}
    &:disabled {
        opacity: 0.6;
        cursor: not-allowed;
    }
`),L={warning:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],success:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],info:["var(--bg-surface)","var(--border)","var(--text-secondary)"]},D=(n.Z.div`
    padding: 10px 12px;
    margin: 6px 0;
    border-radius: ${s.md};
    font-size: 0.92em;
    ${e=>{const[r,t,o]=L[e.variant]??L.info;return i.iv`
            background: ${r};
            border: 1px solid ${t};
            color: ${o};
        `}}
`,n.Z.div`
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: ${s.lg};
    padding: ${c.md} ${c.lg};
    margin-bottom: ${c.md};
    transition: border-color 0.15s ease;
    &:hover {
        border-color: var(--border-light);
    }
`),H=(n.Z.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${c.sm};
    margin-bottom: ${c.xs};
`,n.Z.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${c.sm};
    color: var(--text-secondary);
    font-size: 0.85em;
    margin-bottom: ${c.sm};
    & > span + span::before {
        content: '·';
        margin-right: ${c.sm};
        color: var(--text-muted);
    }
`,n.Z.div`
    color: var(--text-primary);
    font-size: 0.95em;
`),q=(n.Z.div`
    display: flex;
    gap: ${c.sm};
    margin-top: ${c.sm};
    padding-top: ${c.sm};
    border-top: 1px solid var(--border);
`,{removed:["var(--removed-bg)","var(--removed-border)","var(--removed-text)"],deleted:["var(--deleted-bg)","var(--deleted-border)","var(--deleted-text)"],approved:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],locked:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],unlocked:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],edited:["var(--bg-surface-hover)","var(--border)","var(--text-primary)"],default:["var(--bg-surface-hover)","var(--border)","var(--text-secondary)"]}),N=(n.Z.span`
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: ${s.pill};
    font-weight: 700;
    font-size: 0.75em;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    border: 1px solid transparent;
    ${e=>{const[r,t,o]=q[e.variant??"default"]??q.default;return i.iv`
            background: ${r};
            border-color: ${t};
            color: ${o};
        `}}
`,n.Z.h2`
    font-size: 0.78em;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-secondary);
    margin: ${c.lg} 0 ${c.sm} 0;
    padding-bottom: ${c.xs};
    border-bottom: 1px solid var(--border);
`),U=(n.Z.span`
    color: var(--author);
    font-weight: 600;
`,n.Z.span`
    color: var(--text-secondary);
`,n.Z.h3`
    margin: ${c.xs} 0 ${c.sm} 0;
    color: var(--text-primary);
`,n.Z.div`
    font-size: 0.95em;
`,n.Z.div`
    max-width: 820px;
    margin: 0 auto;
    padding: ${c.xl} ${c.lg};
`,n.Z.div`
  max-width: 720px;
  margin: 0 auto;
  padding: ${c.xl};
`),V=n.Z.div`
  text-align: center;
  padding: ${c.xl} 0;
  border-bottom: 1px solid var(--border);
  margin-bottom: ${c.xl};
`,W=n.Z.h1`
  font-size: 28px;
  margin: 0 0 ${c.sm} 0;
`,G=n.Z.p`
  color: var(--text-secondary);
  margin: 0;
  font-size: 1.1em;
`,K=n.Z.div`
  margin-bottom: ${c.lg};
  & > h3 {
    display: flex;
    align-items: center;
    gap: ${c.sm};
    margin-bottom: ${c.xs};
  }
  & > p {
    margin: 0;
    color: var(--text-secondary);
  }
`,Q=n.Z.div`
  text-align: center;
  margin-top: ${c.xl};
  padding-top: ${c.lg};
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 0.9em;
`;function Y(){const[e,r]=(0,a.useState)(null);return(0,a.useEffect)((()=>{Z().then((e=>r(e.on)),(()=>r(!1)))}),[]),(0,o.jsxs)(K,{children:[(0,o.jsx)("h3",{children:"Keep a private copy of comments you read"}),(0,o.jsx)("p",{children:z}),I()?(0,o.jsx)("p",{children:"Private windows keep no copies. Turn it on from a normal window."}):!1===e?(0,o.jsx)("p",{children:(0,o.jsx)(R,{variant:"primary",onClick:()=>S({on:!0}).then((()=>r(!0))),children:"Turn it on"})}):e?(0,o.jsx)("p",{children:"It's on. You can turn it off in options."}):null]})}!function(e){(0,d.createRoot)(document.getElementById("root")).render((0,o.jsxs)(o.Fragment,{children:[(0,o.jsx)(v,{}),(0,o.jsx)(e,{})]}))}((function(){const e=(()=>{try{return chrome.runtime.getManifest().version}catch{return""}})();return(0,o.jsxs)(U,{children:[(0,o.jsxs)(V,{children:[(0,o.jsx)(W,{children:"What's new in reveddit real-time"}),(0,o.jsx)(G,{children:e?`Version ${e}`:""})]}),(0,o.jsx)(N,{children:"New"}),(0,o.jsx)(D,{children:(0,o.jsx)(H,{children:(0,o.jsx)(Y,{})})}),(0,o.jsx)(N,{children:"Earlier highlights"}),(0,o.jsx)(D,{children:(0,o.jsxs)(H,{children:[(0,o.jsxs)(K,{children:[(0,o.jsx)("h3",{children:"Fresh look, dark by default"}),(0,o.jsx)("p",{children:"The popup, options, and history pages have been rebuilt to match the revddit.com design. Dark is the default, with a light mode you can pick from the options page."})]}),(0,o.jsxs)(K,{children:[(0,o.jsx)("h3",{children:"History shows real comments and posts"}),(0,o.jsx)("p",{children:"Each removal, deletion, or lock now renders as a Reddit-style card with the full markdown body — no more truncated link labels. Filter and sort from the top of the page."})]}),(0,o.jsxs)(K,{children:[(0,o.jsx)("h3",{children:"Same settings, clearer layout"}),(0,o.jsx)("p",{children:"All of your existing options and subscriptions carry over unchanged. The options page is now grouped into sections so nothing gets lost."})]})]})}),(0,o.jsxs)(Q,{children:[(0,o.jsx)(R,{variant:"primary",onClick:()=>{try{chrome.tabs.create({url:chrome.runtime.getURL("src/history.html")})}catch(e){console.log("openHistory failed:",e)}},children:"Open history"}),(0,o.jsxs)("div",{style:{marginTop:16},children:["Questions or feedback?"," ",(0,o.jsx)(C,{href:"https://github.com/reveddit/real-time-extension/issues",target:"_blank",rel:"noreferrer",children:"GitHub issues"})]})]})]})}))}},a={};function n(e){var r=a[e];if(void 0!==r)return r.exports;var t=a[e]={exports:{}};return o[e].call(t.exports,t,t.exports,n),t.exports}n.m=o,e=[],n.O=(r,t,o,a)=>{if(!t){var d=1/0;for(l=0;l<e.length;l++){for(var[t,o,a]=e[l],i=!0,s=0;s<t.length;s++)(!1&a||d>=a)&&Object.keys(n.O).every((e=>n.O[e](t[s])))?t.splice(s--,1):(i=!1,a<d&&(d=a));if(i){e.splice(l--,1);var c=o();void 0!==c&&(r=c)}}return r}a=a||0;for(var l=e.length;l>0&&e[l-1][2]>a;l--)e[l]=e[l-1];e[l]=[t,o,a]},n.n=e=>{var r=e&&e.__esModule?()=>e.default:()=>e;return n.d(r,{a:r}),r},t=Object.getPrototypeOf?e=>Object.getPrototypeOf(e):e=>e.__proto__,n.t=function(e,o){if(1&o&&(e=this(e)),8&o)return e;if("object"==typeof e&&e){if(4&o&&e.__esModule)return e;if(16&o&&"function"==typeof e.then)return e}var a=Object.create(null);n.r(a);var d={};r=r||[null,t({}),t([]),t(t)];for(var i=2&o&&e;"object"==typeof i&&!~r.indexOf(i);i=t(i))Object.getOwnPropertyNames(i).forEach((r=>d[r]=()=>e[r]));return d.default=()=>e,n.d(a,d),a},n.d=(e,r)=>{for(var t in r)n.o(r,t)&&!n.o(e,t)&&Object.defineProperty(e,t,{enumerable:!0,get:r[t]})},n.o=(e,r)=>Object.prototype.hasOwnProperty.call(e,r),n.r=e=>{"undefined"!=typeof Symbol&&Symbol.toStringTag&&Object.defineProperty(e,Symbol.toStringTag,{value:"Module"}),Object.defineProperty(e,"__esModule",{value:!0})},(()=>{var e={47:0};n.O.j=r=>0===e[r];var r=(r,t)=>{var o,a,[d,i,s]=t,c=0;if(d.some((r=>0!==e[r]))){for(o in i)n.o(i,o)&&(n.m[o]=i[o]);if(s)var l=s(n)}for(r&&r(t);c<d.length;c++)a=d[c],n.o(e,a)&&e[a]&&e[a][0](),e[a]=0;return n.O(l)},t=self.webpackChunkreveddit_real_time=self.webpackChunkreveddit_real_time||[];t.forEach(r.bind(null,0)),t.push=r.bind(null,t.push.bind(t))})();var d=n.O(void 0,[736],(()=>n(761)));d=n.O(d)})();