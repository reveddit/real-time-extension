(()=>{"use strict";var e,t,o,r={952:(e,t,o)=>{var r=o(893),n=o(294),a=o(206);const i="notifyme";const s=new Map,c=(e,t,o)=>new Promise(((r,n)=>{const a=()=>{const e=Promise.resolve().then(t);let o;e.then(r,n);const a=new Promise((e=>o=setTimeout(e,1e4)));return Promise.race([e.then((()=>{}),(()=>{})),a]).finally((()=>clearTimeout(o)))},i=globalThis.navigator?.locks;if(i?.request)return void i.request(`reveddit:${e}`,{mode:o},a).catch(n);const c=s.get(e)??Promise.resolve();if("shared"===o)return void c.then(a);const d=c.then(a);s.set(e,d),d.then((()=>{s.get(e)===d&&s.delete(e)}))}));var d=o(150),l=o.n(d);const u=(e,t,o=(e=>e))=>l().storage.local.get({[e]:t}).then((r=>o(r[e]||t))),h=(e,t,o)=>c(e,(async()=>{const r=await u(e,t);await l().storage.local.set({[e]:o(r)??r})}),"exclusive"),m="personal_archive",g=[7,30,90],b={on:!1,days:30,resetAt:0},p=e=>({on:!0===e?.on,days:g.includes(e?.days)?e.days:b.days,resetAt:Number(e?.resetAt)||0}),v=()=>u(m,b,p),f=e=>h(m,b,(t=>{const o=p(t),r=!1===e.on&&o.on||e.cleared;return p({...o,..."on"in e&&{on:e.on},..."days"in e&&{days:e.days},...r&&{resetAt:Date.now()}})})),x=(e,t)=>{const o=new Date(e),r=o.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});return o.toDateString()===new Date(t).toDateString()?r:`${o.toLocaleDateString([],{month:"short",day:"numeric"})}, ${r}`};var y=o(745),k=o(917);const j={sm:"4px",md:"6px",lg:"8px",pill:"999px"},w={xs:"4px",sm:"8px",md:"12px",lg:"16px",xl:"24px"},$={body:'-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',mono:"ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"},C=k.iv`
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
`,_=k.iv`
    html,
    body {
        margin: 0;
        background: var(--bg-primary);
        color: var(--text-primary);
        font-family: ${$.body};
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
        margin: ${w.md} 0;
    }

    h1,
    h2,
    h3,
    h4 {
        color: var(--text-primary);
    }
    h1 {
        font-size: 22px;
        margin: 0 0 ${w.lg} 0;
    }
    h2 {
        font-size: 18px;
        margin: 0 0 ${w.md} 0;
    }
    h3 {
        font-size: 16px;
        margin: 0 0 ${w.sm} 0;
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
        border-radius: ${j.sm};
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
`,S=k.iv`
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
        border-radius: ${j.md};
    }
    .md-body code {
        background: var(--code-bg);
        border: 1px solid var(--code-border);
        border-radius: 3px;
        padding: 0 4px;
        font-family: ${$.mono};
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
`,Z="ui_theme";function M(e){document.documentElement.setAttribute("data-theme",function(e){return"auto"===e?window.matchMedia?.("(prefers-color-scheme: light)").matches?"light":"dark":e}(e))}function A(){return(0,n.useEffect)((()=>{try{chrome.storage.local.get([Z],(e=>{M(e?.[Z]||"auto")}))}catch{M("auto")}const e=window.matchMedia?.("(prefers-color-scheme: light)"),t=()=>{try{chrome.storage.local.get([Z],(e=>{"auto"===(e?.[Z]||"auto")&&M("auto")}))}catch(e){}};e?.addEventListener?.("change",t);const o=(e,t)=>{"local"===t&&e[Z]&&M(e[Z].newValue||"auto")};return chrome.storage.onChanged.addListener(o),()=>{e?.removeEventListener?.("change",t),chrome.storage.onChanged.removeListener(o)}}),[]),(0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(k.xB,{styles:C}),(0,r.jsx)(k.xB,{styles:_}),(0,r.jsx)(k.xB,{styles:S})]})}const O=a.Z.a`
    color: var(--link);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,R=(a.Z.a`
    color: var(--text-secondary);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,a.Z.button`
    display: block;
    width: 100%;
    margin-top: 6px;
    padding: 8px 10px;
    background: var(--accent);
    color: var(--text-on-accent);
    border: 0;
    border-radius: ${j.md};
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
`),T=((0,a.Z)(R)`
    background: transparent;
    color: var(--text-primary);
    border: 1px solid var(--border-light);
    &:hover {
        background: var(--bg-surface-hover);
    }
`,a.Z.button`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: ${j.md};
    font-size: 0.92em;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition:
        background 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease;
    ${e=>{switch(e.variant){case"secondary":return k.iv`
                    background: var(--button-bg);
                    color: var(--button-text);
                    border-color: var(--border);
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;case"ghost":return k.iv`
                    background: transparent;
                    color: var(--link);
                    border-color: transparent;
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;default:return k.iv`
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
`),z={warning:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],success:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],info:["var(--bg-surface)","var(--border)","var(--text-secondary)"]},I=a.Z.div`
    padding: 10px 12px;
    margin: 6px 0;
    border-radius: ${j.md};
    font-size: 0.92em;
    ${e=>{const[t,o,r]=z[e.variant]??z.info;return k.iv`
            background: ${t};
            border: 1px solid ${o};
            color: ${r};
        `}}
`,L=(a.Z.div`
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: ${j.lg};
    padding: ${w.md} ${w.lg};
    margin-bottom: ${w.md};
    transition: border-color 0.15s ease;
    &:hover {
        border-color: var(--border-light);
    }
`,a.Z.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${w.sm};
    margin-bottom: ${w.xs};
`,a.Z.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${w.sm};
    color: var(--text-secondary);
    font-size: 0.85em;
    margin-bottom: ${w.sm};
    & > span + span::before {
        content: '·';
        margin-right: ${w.sm};
        color: var(--text-muted);
    }
`,a.Z.div`
    color: var(--text-primary);
    font-size: 0.95em;
`,a.Z.div`
    display: flex;
    gap: ${w.sm};
    margin-top: ${w.sm};
    padding-top: ${w.sm};
    border-top: 1px solid var(--border);
`,{removed:["var(--removed-bg)","var(--removed-border)","var(--removed-text)"],deleted:["var(--deleted-bg)","var(--deleted-border)","var(--deleted-text)"],approved:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],locked:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],unlocked:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],edited:["var(--bg-surface-hover)","var(--border)","var(--text-primary)"],default:["var(--bg-surface-hover)","var(--border)","var(--text-secondary)"]}),E=(a.Z.span`
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: ${j.pill};
    font-weight: 700;
    font-size: 0.75em;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    border: 1px solid transparent;
    ${e=>{const[t,o,r]=L[e.variant??"default"]??L.default;return k.iv`
            background: ${t};
            border-color: ${o};
            color: ${r};
        `}}
`,a.Z.h2`
    font-size: 0.78em;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-secondary);
    margin: ${w.lg} 0 ${w.sm} 0;
    padding-bottom: ${w.xs};
    border-bottom: 1px solid var(--border);
`),P=(a.Z.span`
    color: var(--author);
    font-weight: 600;
`,a.Z.span`
    color: var(--text-secondary);
`,a.Z.h3`
    margin: ${w.xs} 0 ${w.sm} 0;
    color: var(--text-primary);
`,a.Z.div`
    font-size: 0.95em;
`,a.Z.div`
    max-width: 820px;
    margin: 0 auto;
    padding: ${w.xl} ${w.lg};
`,a.Z.p`
  color: var(--text-secondary);
  font-size: 0.88em;
  margin: ${w.sm} 0;
`),B=a.Z.div`
  display: flex;
  gap: ${w.sm};
  margin-top: ${w.sm};
`,F=a.Z.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${w.md};
  padding: ${w.sm} 0;
  border-bottom: 1px solid var(--border);
  &:last-child {
    border-bottom: 0;
  }
  & > label {
    color: var(--text-primary);
    flex: 1;
  }
  & > input[type='text'],
  & > input[type='number'],
  & > select {
    width: 90px;
    text-align: right;
  }
`,D=a.Z.div``,N=({label:e,checked:t,onChange:o})=>(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:e}),(0,r.jsx)("input",{type:"checkbox",checked:t,onChange:e=>o(e.target.checked)})]}),Y=chrome.runtime.sendMessage,H=chrome.runtime,U=a.Z.dialog`
  max-width: 400px;
  padding: ${w.lg};
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: ${j.lg};
  &::backdrop {
    background: rgba(0, 0, 0, 0.45);
  }
  h3 {
    margin: 0 0 ${w.sm};
    font-size: 1em;
  }
  p {
    margin: 0 0 ${w.md};
    color: var(--text-secondary);
    font-size: 0.92em;
  }
`,W=a.Z.div`
  display: flex;
  justify-content: flex-end;
  gap: ${w.sm};
`,q=8;function V({anchor:e,title:t,text:o,confirmLabel:a,onConfirm:i,onCancel:s}){const c=(0,n.useRef)(null);return(0,n.useEffect)((()=>{const t=c.current;if(e&&t&&!t.open){t.showModal();const o=e.getBoundingClientRect(),r=t.offsetHeight,n=Math.max(q,Math.min(o.top+o.height/2-r/2,window.innerHeight-r-q));t.style.margin=`${n}px auto auto`}!e&&t?.open&&t.close()}),[e]),(0,r.jsxs)(U,{ref:c,"aria-label":t,onCancel:e=>{e.preventDefault(),s()},children:[(0,r.jsx)("h3",{children:t}),(0,r.jsx)("p",{children:o}),(0,r.jsxs)(W,{children:[(0,r.jsx)(T,{variant:"secondary",onClick:s,children:"cancel"}),(0,r.jsx)(T,{variant:"primary",onClick:i,autoFocus:!0,children:a})]})]})}new Set(["cycle","auth","feed","ratelimit","news","ui"]);new Set;const K={tokenFields:["jsc_token","token"],solutionRegex:'await\\(async e=>e\\+e\\)\\("([^"]*)"\\)'};const G={commentIdAttributes:["thingId","thing-id"],postIdAttributes:["id"],postBannerSlots:["post-removed-banner"],commentButtonSlots:["comment-share"],postButtonSlots:["action-row-whitespace"],commentTextSlots:["comment"],authorDeletedAttributes:["is-comment-deleted"],commentPostAttributes:["postId"],commentPermalinkAttributes:["permalink"]},J={commentIdAttributes:"comment_id_attributes",postIdAttributes:"post_id_attributes",postBannerSlots:"post_banner_slots",commentButtonSlots:"comment_button_slots",postButtonSlots:"post_button_slots",commentTextSlots:"comment_text_slots",authorDeletedAttributes:"author_deleted_attributes",commentPostAttributes:"comment_post_attributes",commentPermalinkAttributes:"comment_permalink_attributes"},Q=Object.keys(J),X=e=>Object.fromEntries(Q.map((t=>{const o=e[t]||[];return[t,[...o,...G[t].filter((e=>!o.includes(e)))]]})));X({});const ee={paths:["/login","/account/login","/register","/account/register"],markers:[]};new Set([429]);const te="viewer_account",oe="viewer_connect",re="viewer_connect_result",ne=(e,t)=>!!e&&!!t&&e.toLowerCase()===t.toLowerCase(),ae=()=>{try{return!!globalThis.chrome?.extension?.inIncognitoContext}catch{return!1}};Promise.resolve();const ie="viewer_identity",se="https://www.reveddit.com/about/reddit-login/",ce={same_account:"That's your main account. Connect a different one.",not_signed_in:"The sign-in ended before an account signed in. Your own login is back.",unconfirmed:"Reddit didn't say which account signed in, so the sign-in was undone. Your own login is back. Try again in a few minutes.",cancelled:"Sign-in cancelled. Your own login is back.",timed_out:"The sign-in took too long, so it ended. Your own login is back.",no_tab:"Couldn't open Reddit's login page."},de=6e5;function le(){const[e,t]=(0,n.useState)(null),[o,a]=(0,n.useState)(!1),[i,s]=(0,n.useState)(""),[c,d]=(0,n.useState)(!1),[l,u]=(0,n.useState)(null),[h,m]=(0,n.useState)(!1),[g,b]=(0,n.useState)(null);(0,n.useEffect)((()=>{const e=[te,oe,re,ie,"last_logged_in_user"],o=()=>{chrome.storage.local.get(e,(e=>{const o=e?.[te];t(o&&"string"==typeof o.name?{name:o.name,connectedAt:Number(o.connectedAt)||0}:null);const r=e?.[ie];a(!!o&&r?.token===o.token&&"signed_out"===r?.result),s(String(e?.last_logged_in_user||"")),d(!!e?.[oe]);const n=e?.[re];u(n&&Date.now()-Number(n.t)<de?n:null)}))},r=(t,r)=>{"local"===r&&e.some((e=>e in t))&&o()};return o(),chrome.storage.onChanged.addListener(r),"#second-account"===window.location.hash&&setTimeout((()=>document.getElementById("second-account")?.scrollIntoView()),0),()=>chrome.storage.onChanged.removeListener(r)}),[]);const p=e=>{m(!0),Y({action:e},(()=>{H.lastError,m(!1)}))};return(0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(E,{id:"second-account",children:"Second account"}),(0,r.jsx)(P,{children:"When Reddit asks for a login before it shows profiles, the extension checks your posts and comments through a second Reddit account, the way other people see them. It only reads: it never posts, votes or joins anything."}),ae()?(0,r.jsxs)(P,{children:[e?`Connected: u/${e.name}. `:"","To connect or change the second account, open these options in a normal window, not a private or incognito one."]}):c?(0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(P,{children:"Waiting for you to sign in on Reddit's page. Your other Reddit tabs are signed out until then."}),(0,r.jsx)(B,{children:(0,r.jsx)(T,{variant:"secondary",onClick:()=>p("viewer-connect-cancel"),disabled:h,children:"cancel"})})]}):!e||ne(e.name,i)||o?(0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(P,{children:e&&ne(e.name,i)?(0,r.jsxs)(r.Fragment,{children:["u/",e.name," is connected, but it's also the account you're signed in to Reddit with, so it can't check its own posts and comments. Connect a different account to check them."]}):e?(0,r.jsxs)(r.Fragment,{children:["u/",e.name," was signed out of Reddit, so your posts and comments aren't being checked. Connect it again to pick up where it left off."]}):(0,r.jsx)(r.Fragment,{children:"Use an account that isn't your main one, isn't a moderator where you post, and that you haven't blocked. You'll sign in on Reddit's own page."})}),(0,r.jsxs)(B,{style:{alignItems:"center"},children:[(0,r.jsx)(T,{variant:"primary",onClick:e=>b(e.currentTarget),disabled:h,children:e?ne(e.name,i)?"connect a different account":"connect it again":"connect a second account"}),e&&(0,r.jsx)(T,{variant:"secondary",onClick:()=>p("viewer-disconnect"),disabled:h,children:"disconnect"}),(0,r.jsx)(O,{target:"_blank",href:se,children:"Why?"})]})]}):(0,r.jsxs)(r.Fragment,{children:[(0,r.jsxs)(P,{children:["Connected: u/",e.name,e.connectedAt?`, since ${new Date(e.connectedAt).toLocaleDateString()}`:"",". Your posts and comments are checked through it."]}),(0,r.jsx)(B,{children:(0,r.jsx)(T,{variant:"secondary",onClick:()=>p("viewer-disconnect"),disabled:h,children:"disconnect"})})]}),(0,r.jsx)(V,{anchor:g,title:"Connect a second account",text:"You'll be briefly signed out of Reddit while you sign in to the second account. But you'll be signed back in automatically when you finish.",confirmLabel:"continue",onConfirm:()=>{b(null),p("viewer-connect-start")},onCancel:()=>b(null)}),l?.ok&&e&&(0,r.jsx)(I,{variant:"success",children:"✓ Connected, and your own login is back."}),l&&!l.ok&&l.error&&ce[l.error]&&(0,r.jsx)(I,{variant:"warning",children:ce[l.error]})]})}const ue="archive-usage",he="archive-clear",me=({comments:e,bytes:t})=>e?`${e.toLocaleString("en-US")} ${1===e?"comment":"comments"} kept, about ${t<1048576?`${Math.max(1,Math.round(t/1024))} KB`:`${Math.round(t/1024/1024)} MB`}`:"No comments kept yet.";function ge(){const[e,t]=(0,n.useState)(null),[o,a]=(0,n.useState)(""),[i,s]=(0,n.useState)(null),[c,d]=(0,n.useState)(!1),l=()=>Y({action:ue},(e=>{H.lastError,a(e?.ok?me(e):"")}));(0,n.useEffect)((()=>{v().then(t,(()=>t(p(void 0)))),l();const e=(e,o)=>{"local"===o&&m in e&&(t(p(e[m].newValue)),l())};return chrome.storage.onChanged.addListener(e),()=>chrome.storage.onChanged.removeListener(e)}),[]);const u=e=>{t((t=>t&&{...t,...e})),f(e)};return e?(0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(E,{id:"personal-archive",children:"Comments you read"}),ae()?(0,r.jsx)(P,{children:"Private and incognito windows keep no copies of the comments you read. Change this from a normal window."}):(0,r.jsxs)(r.Fragment,{children:[(0,r.jsxs)(D,{children:[(0,r.jsx)(N,{label:"Keep a private copy of comments you read (only in this browser)",checked:e.on,onChange:e=>u({on:e})}),(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"keep each copy for"}),(0,r.jsx)("select",{value:e.days,onChange:e=>u({days:Number(e.target.value)}),children:g.map((e=>(0,r.jsxs)("option",{value:e,children:[e," days"]},e)))})]})]}),(0,r.jsx)(P,{children:"When a moderator removes a comment you read on a Reddit thread, your copy shows in its place on new reddit, marked as yours. Copies never leave this browser, and private windows keep none. Clearing the browser's history or site data doesn't remove them, so use the button below. A copy goes once you haven't seen its comment for the days chosen above, and if the disk gets nearly full the browser may remove them."}),o&&(0,r.jsx)(P,{children:o}),c&&(0,r.jsx)(P,{children:"Clearing didn't finish. Try again."}),(0,r.jsx)(B,{children:(0,r.jsx)(T,{variant:"secondary",onClick:e=>s(e.currentTarget),children:"clear saved comments"})}),(0,r.jsx)(V,{anchor:i,title:"Clear saved comments",text:"This deletes every copy of a comment you read that's kept in this browser. It can't be undone.",confirmLabel:"clear",onConfirm:()=>{s(null),Y({action:he},(e=>{H.lastError,d(!e?.ok),l()}))},onCancel:()=>s(null)})]})]}):null}const be=a.Z.div`
  width: 380px;
  min-height: 300px;
  padding: ${w.lg};
`,pe=a.Z.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${w.md};
  margin-bottom: ${w.md};
`,ve=a.Z.h1`
  margin: 0;
  font-size: 18px;
`,fe=a.Z.div`
  font-size: 0.8em;
  font-weight: normal;
  color: var(--text-secondary);
  margin-top: 3px;
  max-width: 28em;
`,xe=a.Z.select`
  && {
    width: auto;
    min-width: 175px;
    text-align: left;
  }
`,ye=a.Z.div`
  font-size: 0.9em;
  margin-top: ${w.xs};
`,ke=a.Z.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: ${w.lg};
  padding-top: ${w.md};
  border-top: 1px solid var(--border);
  gap: ${w.md};
`,je=e=>e.track?e.notify?"notify":"badge":"off",we=[{value:"notify",label:"badge + notifications"},{value:"badge",label:"badge only"},{value:"off",label:"off"}];!function(e){(0,y.createRoot)(document.getElementById("root")).render((0,r.jsxs)(r.Fragment,{children:[(0,r.jsx)(A,{}),(0,r.jsx)(e,{})]}))}((function(){const[e,t]=(0,n.useState)(""),[o,a]=(0,n.useState)(""),[s,c]=(0,n.useState)("off"),[d,u]=(0,n.useState)("off"),[h,m]=(0,n.useState)(!1),[g,b]=(0,n.useState)(!0),[p,v]=(0,n.useState)("auto"),[f,y]=(0,n.useState)(""),[k,j]=(0,n.useState)(!1),[w,$]=(0,n.useState)(!1),[C,_]=(0,n.useState)(!1),[S,A]=(0,n.useState)(""),[R,z]=(0,n.useState)(!1);(0,n.useEffect)((()=>{let e=!1;const o=(e,t)=>{"sync"===t&&e.options&&r()},r=()=>{var r;r=r=>{if(e||!r||!Object.keys(r).length)return;e=!0,chrome.storage.onChanged.removeListener(o);const n=r,i=n.removal_status||{},s=n.lock_status||{};t(String(n.interval??1)),a(String(n.seen_count||2)),c(je(i)),u(je(s)),m(!!n.hide_subscribe),b(!1!==n.highlight_own_profile_status),j(!0)},l().storage.sync.get(["options"]).then((e=>r((e||{}).options))).catch((e=>(console.log(e),r({}))))};return chrome.storage.onChanged.addListener(o),r(),chrome.storage.local.get([Z],(e=>{v(e?.[Z]||"auto")})),Y({action:"get-diag-status"},(e=>{if(H.lastError||!e||e.error)return;const t=((e,t=Date.now())=>{const o=[];return e.itemsFailingSince?o.push(e.itemsCheckedAt?`last good check ${x(e.itemsCheckedAt,t)}`:`checks failing since ${x(e.itemsFailingSince,t)}`):e.lastCheck&&o.push(`last check ${x(1e3*e.lastCheck,t)}`),e.backoffRemainingMs&&e.backoffRemainingMs>0?o.push(`paused ~${Math.max(1,Math.ceil(e.backoffRemainingMs/6e4))} min (Reddit rate limit)`):e.nextCheck&&e.nextCheck>t&&o.push(`next ~${x(e.nextCheck,t)}`),o.join(" · ")})(e);t&&A(t)})),()=>chrome.storage.onChanged.removeListener(o)}),[]);const L=e=>{v(e),function(e){chrome.storage.local.set({[Z]:e}),M(e)}(e)},U=()=>{const t=Number(e),r=Number(o),n=e=>{y(e),setTimeout((()=>y("")),2800)};return Number.isInteger(t)&&t>0?Number.isInteger(r)&&r>0?(y(""),a={seen_count:r,interval:t,removal_status:{track:"off"!==s,notify:"notify"===s},lock_status:{track:"off"!==d,notify:"notify"===d},hide_subscribe:h,highlight_own_profile_status:g},c=()=>{var e;e=t,chrome.alarms.clear(i),chrome.alarms.create(i,{delayInMinutes:1,periodInMinutes:e}),chrome.runtime.sendMessage({action:"update-badge"}),window.close()},void chrome.storage.sync.set({options:a},c)):n('"same-status count before alert" must be a positive integer'):n('"minutes between Reddit checks" must be a positive integer');var a,c};return k?(0,r.jsxs)(be,{children:[(0,r.jsxs)(pe,{children:[(0,r.jsx)(ve,{children:"Options"}),(0,r.jsx)(T,{variant:"primary",onClick:U,children:"save"})]}),(0,r.jsx)(E,{children:"Subscriptions"}),(0,r.jsx)(D,{children:(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"other subscriptions"}),(0,r.jsx)(O,{target:"_blank",href:"/src/other.html",children:"manage ↗"})]})}),(0,r.jsx)(le,{}),(0,r.jsx)(ge,{}),(0,r.jsx)(E,{children:"Tracking & notification"}),(0,r.jsxs)(D,{children:[(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"removed content"}),(0,r.jsx)(xe,{value:s,onChange:e=>c(e.target.value),children:we.map((e=>(0,r.jsx)("option",{value:e.value,children:e.label},e.value)))})]}),(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"locked content"}),(0,r.jsx)(xe,{value:d,onChange:e=>u(e.target.value),children:we.map((e=>(0,r.jsx)("option",{value:e.value,children:e.label},e.value)))})]})]}),("notify"===s||"notify"===d)&&(0,r.jsx)(ye,{children:(0,r.jsx)(O,{href:"#",onClick:e=>{e.preventDefault(),"notify"===s&&c("badge"),"notify"===d&&u("badge")},children:"turn off all notifications"})}),(0,r.jsx)(P,{children:'"badge only" counts changes on the toolbar icon and in history, without showing system notifications.'}),(0,r.jsx)(E,{children:"Polling"}),(0,r.jsxs)(D,{children:[(0,r.jsxs)(F,{children:[(0,r.jsxs)("label",{children:["minutes between Reddit checks",(0,r.jsx)(fe,{children:"How often the extension checks Reddit for removed content. Increase this if Reddit rate-limits you (429 errors)."})]}),(0,r.jsx)("input",{type:"text",value:e,onChange:e=>t(e.target.value)})]}),(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"same-status count before alert"}),(0,r.jsx)("input",{type:"text",value:o,onChange:e=>a(e.target.value)})]}),(0,r.jsx)(N,{label:"hide subscribe button",checked:h,onChange:m}),(0,r.jsx)(N,{label:"flag your removed/locked content on your own profile",checked:g,onChange:b})]}),(0,r.jsx)(E,{children:"Appearance"}),(0,r.jsx)(D,{children:(0,r.jsxs)(F,{children:[(0,r.jsx)("label",{children:"theme"}),(0,r.jsxs)("select",{value:p,onChange:e=>L(e.target.value),children:[(0,r.jsx)("option",{value:"auto",children:"auto"}),(0,r.jsx)("option",{value:"dark",children:"dark"}),(0,r.jsx)("option",{value:"light",children:"light"})]})]})}),(0,r.jsx)(E,{children:"Diagnostics"}),(0,r.jsx)(P,{children:"If removal detection seems broken, run a check, then copy the log and include it in a GitHub issue or email. The log stays on this device — nothing is sent automatically. Your username is left out unless you include it. The log lists the ids of your recent posts and comments, which let the developer check what happened to them, so leave them in if you can. Hidden, each becomes a stand-in that can't be traced back, as long as your username stays out too."}),(0,r.jsxs)(D,{children:[(0,r.jsx)(N,{label:"include username in copied log",checked:w,onChange:$}),(0,r.jsx)(N,{label:"hide post and comment ids",checked:C,onChange:_})]}),(0,r.jsxs)(B,{children:[(0,r.jsx)(T,{onClick:()=>{Y({action:"run-check-now"},(e=>{!H.lastError&&e?A(e.throttled?"a manual check already ran in the last minute":"check started — wait about 30 seconds, then copy the log"):A("could not start a check — try reopening this page")}))},children:"check now"}),(0,r.jsx)(T,{onClick:()=>{z(!0),Y({action:"get-diag-log",includeUsername:w,hideIds:C},(e=>{if(z(!1),H.lastError||!e||e.error||"string"!=typeof e.text)return void A("could not read the log — try reopening this page");const t=e.text;navigator.clipboard.writeText(t).then((()=>A(`copied ${t.split("\n").length} lines to the clipboard`)),(()=>A("copy failed — clipboard unavailable")))}))},disabled:R,children:"copy log"}),(0,r.jsx)(T,{onClick:()=>{Y({action:"clear-diag-log"},(()=>{H.lastError||A("log cleared")}))},children:"clear log"})]}),S&&(0,r.jsx)(P,{children:S}),f&&(0,r.jsx)(I,{variant:"warning",children:f}),(0,r.jsxs)(ke,{children:[(0,r.jsx)(O,{href:"#",onClick:e=>{e.preventDefault(),t(String(1)),a(String(2))},children:"reset to defaults"}),(0,r.jsx)(T,{variant:"primary",onClick:U,children:"save"})]})]}):(0,r.jsx)(be,{children:"Loading…"})}))}},n={};function a(e){var t=n[e];if(void 0!==t)return t.exports;var o=n[e]={exports:{}};return r[e].call(o.exports,o,o.exports,a),o.exports}a.m=r,e=[],a.O=(t,o,r,n)=>{if(!o){var i=1/0;for(l=0;l<e.length;l++){for(var[o,r,n]=e[l],s=!0,c=0;c<o.length;c++)(!1&n||i>=n)&&Object.keys(a.O).every((e=>a.O[e](o[c])))?o.splice(c--,1):(s=!1,n<i&&(i=n));if(s){e.splice(l--,1);var d=r();void 0!==d&&(t=d)}}return t}n=n||0;for(var l=e.length;l>0&&e[l-1][2]>n;l--)e[l]=e[l-1];e[l]=[o,r,n]},a.n=e=>{var t=e&&e.__esModule?()=>e.default:()=>e;return a.d(t,{a:t}),t},o=Object.getPrototypeOf?e=>Object.getPrototypeOf(e):e=>e.__proto__,a.t=function(e,r){if(1&r&&(e=this(e)),8&r)return e;if("object"==typeof e&&e){if(4&r&&e.__esModule)return e;if(16&r&&"function"==typeof e.then)return e}var n=Object.create(null);a.r(n);var i={};t=t||[null,o({}),o([]),o(o)];for(var s=2&r&&e;"object"==typeof s&&!~t.indexOf(s);s=o(s))Object.getOwnPropertyNames(s).forEach((t=>i[t]=()=>e[t]));return i.default=()=>e,a.d(n,i),n},a.d=(e,t)=>{for(var o in t)a.o(t,o)&&!a.o(e,o)&&Object.defineProperty(e,o,{enumerable:!0,get:t[o]})},a.o=(e,t)=>Object.prototype.hasOwnProperty.call(e,t),a.r=e=>{"undefined"!=typeof Symbol&&Symbol.toStringTag&&Object.defineProperty(e,Symbol.toStringTag,{value:"Module"}),Object.defineProperty(e,"__esModule",{value:!0})},(()=>{var e={798:0};a.O.j=t=>0===e[t];var t=(t,o)=>{var r,n,[i,s,c]=o,d=0;if(i.some((t=>0!==e[t]))){for(r in s)a.o(s,r)&&(a.m[r]=s[r]);if(c)var l=c(a)}for(t&&t(o);d<i.length;d++)n=i[d],a.o(e,n)&&e[n]&&e[n][0](),e[n]=0;return a.O(l)},o=self.webpackChunkreveddit_real_time=self.webpackChunkreveddit_real_time||[];o.forEach(t.bind(null,0)),o.push=t.bind(null,o.push.bind(o))})();var i=a.O(void 0,[736],(()=>a(952)));i=a.O(i)})();