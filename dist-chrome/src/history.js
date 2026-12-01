(()=>{"use strict";var e,t,r,n={606:(e,t,r)=>{var n=r(893),o=r(294),s=r(206);const a={1:"mod removed",6:"user deleted",2:"approved",3:"locked",4:"unlocked",5:"edited"};const l=e=>e.replace(/&amp;/g,"&").replace(/&gt;/g,">").replace(/&lt;/g,"<").replace(/[^\S\n]+/g," ").substr(0,1e4),i=e=>"t1"===e.substr(0,2);class c{constructor({id:e=null,observed_utc:t=null,change_type:r=null,seen_count:n=null,object:o=null}){o?(this.i=o.i,this.o=o.o,this.g=o.g,this.n=o.n):(this.i=e,this.o=t,this.g=r,this.n=n)}getID(){return this.i}getObservedUTC(){return this.o}getChangeType(){return a[this.g]}getSeenCount(){return this.n}}class u{constructor({item:e=null,observed_utc:t=null,object:r=null}){if(r)this.t=r.t,this.o=r.o,this.c=r.c,this.n=r.n||0,this.r=r.r||0,void 0!==r.ln&&(this.ln=r.ln),void 0!==r.lr&&(this.lr=r.lr),void 0!==r.p&&(this.p=r.p),void 0!==r.b&&(this.b=r.b),void 0!==r.s&&(this.s=r.s);else{let r="";e&&i(e.name)?r=l(e.body||""):e&&(r=e.title||""),this.t=r,this.o=t,this.c=e?e.created_utc:0,this.n=0,this.r=0,e&&i(e.name)&&e.link_id&&(this.p=e.link_id),e&&!i(e.name)&&e.selftext&&(this.b=l(e.selftext)),e&&e.subreddit&&(this.s=e.subreddit)}}setText(e){this.t=l(e)}getText(){return this.t}getBody(){return this.b}getSubreddit(){return this.s}getObservedUTC(){return this.o}getCreatedUTC(){return this.c}getPostID(){return this.p}getCount(e){return this[e]||0}resetCount(e){this[e]=0}incrementCount(e){const t=this.getCount(e)+1;return this[e]=t,t}}const d=e=>{const t=[[60,"second","seconds"],[60,"minute","minutes"],[24,"hour","hours"],[7,"day","days"],[365/12/7,"week","weeks"],[12,"month","months"],[10,"year","years"],[10,"decade","decades"],[10,"century","centuries"],[10,"millenium","millenia"]];if(e<60)return e+" seconds";let r=e;for(let e=0;e<t.length;e++){let n=t[e][0],o=t[e][1],s=t[e][2];if(r<n){let n=r-Math.floor(r),a=Math.round(n*t[e-1][0]);if(t[e-1][0]===a&&(r+=1,a=0),(Math.floor(r)>1||0==Math.floor(r))&&(o=s),e>1&&a>0){let r=t[e-1][1];a>1&&(r=t[e-1][2]),o+=", "+String(a)+" "+r}return String(Math.floor(r))+" "+o}r/=n}},f=e=>{const t=Math.floor((new Date).getTime()/1e3)-e;return d(t)+" ago"};new Map;var h=r(150),g=r.n(h);const p=(e,t,r)=>e+(r?"_u_":"_")+t,b="own_items_check",m=(e,t,r=(e=>e))=>g().storage.local.get({[e]:t}).then((n=>r(n[e]||t))),v="reveddit:followed",k="notification_log",x=(e,t,r,n)=>{const o=p("items",e,t);return o in n&&r in n[o]?new u({object:n[o][r]}):""};var w=r(745),_=r(917);const y={sm:"4px",md:"6px",lg:"8px",pill:"999px"},S={xs:"4px",sm:"8px",md:"12px",lg:"16px",xl:"24px"},j={body:'-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',mono:"ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"},C=_.iv`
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
`,T=_.iv`
    html,
    body {
        margin: 0;
        background: var(--bg-primary);
        color: var(--text-primary);
        font-family: ${j.body};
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
        margin: ${S.md} 0;
    }

    h1,
    h2,
    h3,
    h4 {
        color: var(--text-primary);
    }
    h1 {
        font-size: 22px;
        margin: 0 0 ${S.lg} 0;
    }
    h2 {
        font-size: 18px;
        margin: 0 0 ${S.md} 0;
    }
    h3 {
        font-size: 16px;
        margin: 0 0 ${S.sm} 0;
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
        border-radius: ${y.sm};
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
`,L=_.iv`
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
        border-radius: ${y.md};
    }
    .md-body code {
        background: var(--code-bg);
        border: 1px solid var(--code-border);
        border-radius: 3px;
        padding: 0 4px;
        font-family: ${j.mono};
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
`,$="ui_theme";function A(e){document.documentElement.setAttribute("data-theme",function(e){return"auto"===e?window.matchMedia?.("(prefers-color-scheme: light)").matches?"light":"dark":e}(e))}function O(){return(0,o.useEffect)((()=>{try{chrome.storage.local.get([$],(e=>{A(e?.[$]||"auto")}))}catch{A("auto")}const e=window.matchMedia?.("(prefers-color-scheme: light)"),t=()=>{try{chrome.storage.local.get([$],(e=>{"auto"===(e?.[$]||"auto")&&A("auto")}))}catch(e){}};e?.addEventListener?.("change",t);const r=(e,t)=>{"local"===t&&e[$]&&A(e[$].newValue||"auto")};return chrome.storage.onChanged.addListener(r),()=>{e?.removeEventListener?.("change",t),chrome.storage.onChanged.removeListener(r)}}),[]),(0,n.jsxs)(n.Fragment,{children:[(0,n.jsx)(_.xB,{styles:C}),(0,n.jsx)(_.xB,{styles:T}),(0,n.jsx)(_.xB,{styles:L})]})}const E=s.Z.a`
    color: var(--link);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,M=s.Z.a`
    color: var(--text-secondary);
    text-decoration: none;
    &:hover {
        color: var(--link-hover);
        text-decoration: underline;
    }
`,I=s.Z.button`
    display: block;
    width: 100%;
    margin-top: 6px;
    padding: 8px 10px;
    background: var(--accent);
    color: var(--text-on-accent);
    border: 0;
    border-radius: ${y.md};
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
`,D=((0,s.Z)(I)`
    background: transparent;
    color: var(--text-primary);
    border: 1px solid var(--border-light);
    &:hover {
        background: var(--bg-surface-hover);
    }
`,s.Z.button`
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: ${y.md};
    font-size: 0.92em;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition:
        background 0.15s ease,
        border-color 0.15s ease,
        color 0.15s ease;
    ${e=>{switch(e.variant){case"secondary":return _.iv`
                    background: var(--button-bg);
                    color: var(--button-text);
                    border-color: var(--border);
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;case"ghost":return _.iv`
                    background: transparent;
                    color: var(--link);
                    border-color: transparent;
                    &:hover {
                        background: var(--bg-surface-hover);
                    }
                `;default:return _.iv`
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
`),R={warning:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],success:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],info:["var(--bg-surface)","var(--border)","var(--text-secondary)"]},U=(s.Z.div`
    padding: 10px 12px;
    margin: 6px 0;
    border-radius: ${y.md};
    font-size: 0.92em;
    ${e=>{const[t,r,n]=R[e.variant]??R.info;return _.iv`
            background: ${t};
            border: 1px solid ${r};
            color: ${n};
        `}}
`,s.Z.div`
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: ${y.lg};
    padding: ${S.md} ${S.lg};
    margin-bottom: ${S.md};
    transition: border-color 0.15s ease;
    &:hover {
        border-color: var(--border-light);
    }
`),Z=s.Z.div`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${S.sm};
    margin-bottom: ${S.xs};
`,z=s.Z.div`
    display: flex;
    flex-wrap: wrap;
    gap: ${S.sm};
    color: var(--text-secondary);
    font-size: 0.85em;
    margin-bottom: ${S.sm};
    & > span + span::before {
        content: '·';
        margin-right: ${S.sm};
        color: var(--text-muted);
    }
`,P=s.Z.div`
    color: var(--text-primary);
    font-size: 0.95em;
`,H=s.Z.div`
    display: flex;
    gap: ${S.sm};
    margin-top: ${S.sm};
    padding-top: ${S.sm};
    border-top: 1px solid var(--border);
`,B={removed:["var(--removed-bg)","var(--removed-border)","var(--removed-text)"],deleted:["var(--deleted-bg)","var(--deleted-border)","var(--deleted-text)"],approved:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],locked:["var(--locked-bg)","var(--locked-border)","var(--text-primary)"],unlocked:["var(--approved-bg)","var(--approved-border)","var(--text-primary)"],edited:["var(--bg-surface-hover)","var(--border)","var(--text-primary)"],default:["var(--bg-surface-hover)","var(--border)","var(--text-secondary)"]},N=s.Z.span`
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: ${y.pill};
    font-weight: 700;
    font-size: 0.75em;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    border: 1px solid transparent;
    ${e=>{const[t,r,n]=B[e.variant??"default"]??B.default;return _.iv`
            background: ${t};
            border-color: ${r};
            color: ${n};
        `}}
`,K=(s.Z.h2`
    font-size: 0.78em;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-secondary);
    margin: ${S.lg} 0 ${S.sm} 0;
    padding-bottom: ${S.xs};
    border-bottom: 1px solid var(--border);
`,s.Z.span`
    color: var(--author);
    font-weight: 600;
`),q=s.Z.span`
    color: var(--text-secondary);
`,F=s.Z.h3`
    margin: ${S.xs} 0 ${S.sm} 0;
    color: var(--text-primary);
`,X=s.Z.div`
    font-size: 0.95em;
`,W=s.Z.div`
    max-width: 820px;
    margin: 0 auto;
    padding: ${S.xl} ${S.lg};
`;function Y(e,t){const r=`https://www.reddit.com/comments/${(t??e).substring(3)}`;return t?`${r}/-/${e.substring(3)}?context=3`:r}new Set(["cycle","auth","feed","ratelimit","news","ui"]);new Set;const G={tokenFields:["jsc_token","token"],solutionRegex:'await\\(async e=>e\\+e\\)\\("([^"]*)"\\)'};const V={commentIdAttributes:["thingId","thing-id"],postIdAttributes:["id"],postBannerSlots:["post-removed-banner"],commentButtonSlots:["comment-share"],postButtonSlots:["action-row-whitespace"],commentTextSlots:["comment"],authorDeletedAttributes:["is-comment-deleted"],commentPostAttributes:["postId"],commentPermalinkAttributes:["permalink"]},J={commentIdAttributes:"comment_id_attributes",postIdAttributes:"post_id_attributes",postBannerSlots:"post_banner_slots",commentButtonSlots:"comment_button_slots",postButtonSlots:"post_button_slots",commentTextSlots:"comment_text_slots",authorDeletedAttributes:"author_deleted_attributes",commentPostAttributes:"comment_post_attributes",commentPermalinkAttributes:"comment_permalink_attributes"},Q=Object.keys(J),ee=e=>Object.fromEntries(Q.map((t=>{const r=e[t]||[];return[t,[...r,...V[t].filter((e=>!r.includes(e)))]]})));ee({});const te={paths:["/login","/account/login","/register","/account/register"],markers:[]};const re=async(e,t)=>{try{return(await g().storage.local.get({[e]:t}))[e]||t}catch{return t}},ne=(new Set([429]),"viewer_connect"),oe=async()=>{const e=await re(ne,null);return e&&Number(e.started)>0&&Array.isArray(e.main)?e:null};Promise.resolve();!function(e){function t(e){return" "==e||"\n"==e}function r(e){return/[\x09-\x0d ]/.test(e)}function n(e){return/[A-Za-z0-9]/.test(e)}function o(e){return/[A-Za-z]/.test(e)}function s(e){return/[0-9]/.test(e)}function a(e){return/[0-9a-fA-F]/.test(e)}function l(e){return/[\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f]/.test(e)}function i(e){var t="0123456789ABCDEF";return"%"+t[(240&e)>>4]+t[(15&e)>>0]}function c(e){var t=e.charCodeAt(0);if(t<128)return i(t);if(t>127&&t<2048){var r=i(t>>6&255|192);return r+=i(t>>0&63|128)}r=i(t>>12&255|224);return r+=i(t>>6&63|128),r+=i(t>>0&63|128)}function u(e,t){var n,o=0,s=e.length;if(s<3||"<"!=e[0])return Ke;"/"==e[n=1]&&(o=1,n++);for(var a=0;n<s&&!(a>=t.length);++n,++a)if(e[n]!=t[a])return Ke;return n==s?Ke:r(e[n])||">"==e[n]?o?Fe:qe:Ke}function d(e,t){for(var r,n=0;n<t.s.length;){for(r=n;n<t.s.length&&"\\"!=t.s[n];)n++;if(n>r&&(e.s+=t.s.slice(r,n)),n+1>=t.s.length)break;e.s+=t.s[n+1],n+=2}}var f=1114111;var h=["&AElig;","&Aacute;","&Acirc;","&Agrave;","&Alpha;","&Aring;","&Atilde;","&Auml;","&Beta;","&Ccedil;","&Chi;","&Dagger;","&Delta;","&ETH;","&Eacute;","&Ecirc;","&Egrave;","&Epsilon;","&Eta;","&Euml;","&Gamma;","&Iacute;","&Icirc;","&Igrave;","&Iota;","&Iuml;","&Kappa;","&Lambda;","&Mu;","&Ntilde;","&Nu;","&OElig;","&Oacute;","&Ocirc;","&Ograve;","&Omega;","&Omicron;","&Oslash;","&Otilde;","&Ouml;","&Phi;","&Pi;","&Prime;","&Psi;","&Rho;","&Scaron;","&Sigma;","&THORN;","&Tau;","&Theta;","&Uacute;","&Ucirc;","&Ugrave;","&Upsilon;","&Uuml;","&Xi;","&Yacute;","&Yuml;","&Zeta;","&aacute;","&acirc;","&acute;","&aelig;","&agrave;","&alefsym;","&alpha;","&amp;","&and;","&ang;","&apos;","&aring;","&asymp;","&atilde;","&auml;","&bdquo;","&beta;","&brvbar;","&bull;","&cap;","&ccedil;","&cedil;","&cent;","&chi;","&circ;","&clubs;","&cong;","&copy;","&crarr;","&cup;","&curren;","&dArr;","&dagger;","&darr;","&deg;","&delta;","&diams;","&divide;","&eacute;","&ecirc;","&egrave;","&empty;","&emsp;","&ensp;","&epsilon;","&equiv;","&eta;","&eth;","&euml;","&euro;","&exist;","&fnof;","&forall;","&frac12;","&frac14;","&frac34;","&frasl;","&gamma;","&ge;","&gt;","&hArr;","&harr;","&hearts;","&hellip;","&iacute;","&icirc;","&iexcl;","&igrave;","&image;","&infin;","&int;","&iota;","&iquest;","&isin;","&iuml;","&kappa;","&lArr;","&lambda;","&lang;","&laquo;","&larr;","&lceil;","&ldquo;","&le;","&lfloor;","&lowast;","&loz;","&lrm;","&lsaquo;","&lsquo;","&lt;","&macr;","&mdash;","&micro;","&middot;","&minus;","&mu;","&nabla;","&nbsp;","&ndash;","&ne;","&ni;","&not;","&notin;","&nsub;","&ntilde;","&nu;","&oacute;","&ocirc;","&oelig;","&ograve;","&oline;","&omega;","&omicron;","&oplus;","&or;","&ordf;","&ordm;","&oslash;","&otilde;","&otimes;","&ouml;","&para;","&part;","&permil;","&perp;","&phi;","&pi;","&piv;","&plusmn;","&pound;","&prime;","&prod;","&prop;","&psi;","&quot;","&rArr;","&radic;","&rang;","&raquo;","&rarr;","&rceil;","&rdquo;","&real;","&reg;","&rfloor;","&rho;","&rlm;","&rsaquo;","&rsquo;","&sbquo;","&scaron;","&sdot;","&sect;","&shy;","&sigma;","&sigmaf;","&sim;","&spades;","&sub;","&sube;","&sum;","&sup1;","&sup2;","&sup3;","&sup;","&supe;","&szlig;","&tau;","&there4;","&theta;","&thetasym;","&thinsp;","&thorn;","&tilde;","&times;","&trade;","&uArr;","&uacute;","&uarr;","&ucirc;","&ugrave;","&uml;","&upsih;","&upsilon;","&uuml;","&weierp;","&xi;","&yacute;","&yen;","&yuml;","&zeta;","&zwj;","&zwnj;"],g=[7,7,7,7,7,7,7,7,7,0,0,7,7,0,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,0,0,1,0,0,0,2,3,0,0,0,0,0,0,0,4,0,0,0,0,0,0,0,0,0,0,0,0,5,0,6,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],p=["","&quot;","&amp;","&#39;","&#47;","&lt;","&gt;",""];function b(e,t,r){for(var n,o=0,s=0;o<t.length;){for(n=o;o<t.length&&!(s=g[t.charCodeAt(o)]);)o++;if(o>n&&(e.s+=t.slice(n,o)),o>=t.length)break;"/"!=t[o]||r?7==g[t.charCodeAt(o)]||(e.s+=p[s]):e.s+="/",o++}}var m=[2,2,2,2,2,2,2,2,2,0,0,2,2,0,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,0,1,0,1,1,1,0,0,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0,1,0,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0,0,0,0,1,0,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];function v(e,t){for(var r,n=0;n<t.length;){for(r=n;n<t.length&&1===m[t.charCodeAt(n)];)n++;if(n>r&&(e.s+=t.slice(r,n)),n>=t.length)break;if(2!=m[t.charCodeAt(n)]){switch(t[n]){case"&":e.s+="&amp;";break;case"'":e.s+="&#x27;";break;default:e.s+=c(t[n])}n++}else n++}}function k(e,t,r,n,s){var a,l,i=e.slice(r),c=0;for(l=0;l<t;++l)if("<"==i[l]){t=l;break}for(;t>0;){var u=i[t-1];if("\0"===u)break;if(-1!=="?!.,".indexOf(u))t--;else{if(";"!==u)break;for(var d=t-2;d>0&&o(i[d]);)d--;d<t-2&&"&"==i[d]?t=d:t--}}if(0==t)return 0;switch(a=i[t-1]){case'"':c='"';break;case"'":c="'";break;case")":c="(";break;case"]":c="[";break;case"}":c="{"}if(0!=c){for(var f=0,h=0,g=0;g<t;)i[g]==c?h++:i[g]==a&&f++,g++;f!=h&&t--}return t}function x(e,t){var r,o=0;if(!n(e[0]))return 0;for(r=1;r<e.length-1;++r)if("."==e[r])o++;else if(!n(e[r])&&"-"!=e[r])break;return t||o?r:0}function w(e){var t,r=["http://","https://","ftp://","mailto://","/","git://","steam://","irc://","news://","mumble://","ssh://","ircs://","ts3server://","#"];for(t=0;t<r.length;++t){var n=r[t].length;if(e.length>n&&0==e.toLowerCase().indexOf(r[t])&&/[A-Za-z0-9#\/?]/.test(e[n]))return 1}return 0}function _(e,t,n,o,s){var a=t,i=new We(e,t);if(o<2||n<1||i.getChar(-1)!=s)return 0;if(n>1){var c=i.getChar(-2);return"/"==c?2:l(c)||r(c)?1:0}return a>2&&"/"==i.getChar(-2)&&"\\"==i.getChar(-3)?0:1}function y(e){if(e)for(var t in e)t in this&&(this[t]=e[t])}function S(e,t){this.callbacks=e,this.context=t}function j(){return{nofollow:0,target:null,tocData:{headerCount:0,currentLevel:0,levelOffset:0},toc_id_prefix:null,html_element_whitelist:Tt,html_attr_whitelist:Ct,flags:0,link_attributes:function(e,t,r){r.nofollow&&(e.s+=' rel="nofollow"'),null!=r.target&&(e.s+=' target="'+r.target+'"')}}}function C(e){var t=j();t.flags=null==e?St:e;var r=new S(T(),t);return r.context.flags&Oe&&(r.callbacks.image=null),r.context.flags&Ee&&(r.callbacks.link=null,r.callbacks.autolink=null),(r.context.flags&$e||r.context.flags&Ue)&&(r.callbacks.blockhtml=null),r}function T(){return new y({blockcode:$,blockquote:A,blockhtml:O,header:E,hrule:M,list:I,listitem:D,paragraph:R,table:U,table_row:Z,table_cell:z,autolink:P,codespan:H,double_emphasis:B,emphasis:N,image:K,linebreak:q,link:F,raw_html_tag:W,triple_emphasis:Y,strikethrough:G,superscript:V,entity:null,normal_text:J,doc_header:null,doc_footer:te})}function L(){return new y({blockcode:null,blockquote:null,blockhtml:null,header:Q,hrule:null,list:null,listitem:null,paragraph:null,table:null,table_row:null,table_cell:null,autolink:null,codespan:H,double_emphasis:B,emphasis:N,image:null,linebreak:null,link:ee,raw_html_tag:null,triple_emphasis:Y,strikethrough:G,superscript:V,entity:null,normal_text:null,doc_header:null,doc_footer:re})}function $(e,t,n,o){if(e.s.length&&(e.s+="\n"),n&&n.s.length){var s,a;for(e.s+='<pre><code class="',s=0,a=0;s<n.s.length;++s,++a){for(;s<n.s.length&&r(n.s[s]);)s++;if(s<n.s.length){for(var l=s;s<n.s.length&&!r(n.s[s]);)s++;"."==n.s[l]&&l++,a&&(e.s+=" "),b(e,n.s.slice(l,s),!1)}}e.s+='">'}else e.s+="<pre><code>";t&&b(e,t.s,!1),e.s+="</code></pre>\n"}function A(e,t,r){e.s.length&&(e.s+="\n"),e.s+="<blockquote>\n",t&&(e.s+=t.s),e.s+="</blockquote>\n"}function O(e,t,r){var n,o;if(t){for(o=t.s.length;o>0&&"\n"==t.s[o-1];)o--;for(n=0;n<o&&"\n"==t.s[n];)n++;n>=o||(e.s.length&&(e.s+="\n"),e.s+=t.s.slice(n,o),e.s+="\n")}}function E(e,t,r,n){e.s.length&&(e.s+="\n"),n.flags&Ie?(e.s+="<h"+ +r+' id="',n.toc_id_prefix&&(e.s+=n.toc_id_prefix),e.s+="toc_"+n.tocData.headerCount+++'">'):e.s+="<h"+ +r+">",t&&(e.s+=t.s),e.s+="</h"+ +r+">\n"}function M(e,t){e.s.length&&(e.s+="\n"),e.s+=t.flags&Re?"<hr/>\n":"<hr>\n"}function I(e,t,r,n){e.s.length&&(e.s+="\n"),e.s+=r&oe?"<ol>\n":"<ul>\n",t&&(e.s+=t.s),e.s+=r&oe?"</ol>\n":"</ul>\n"}function D(e,t,r,n){if(e.s+="<li>",t){for(var o=t.s.length;o&&"\n"==t.s[o-1];)o--;e.s+=t.s.slice(0,o)}e.s+="</li>\n"}function R(e,t,n){var o=0;if(e.s.length&&(e.s+="\n"),t&&t.s.length){for(;o<t.s.length&&r(t.s[o]);)o++;if(o!=t.s.length){if(e.s+="<p>",n.flags&De)for(var s;o<t.s.length;){for(s=o;o<t.s.length&&"\n"!=t.data[o];)o++;if(o>s&&(e.s+=t.s.slice(s,o)),o>=t.s.length-1)break;q(e,n),o++}else e.s+=t.s.slice(o);e.s+="</p>\n"}}}function U(e,t,r,n){e.s.length&&(e.s+="\n"),e.s+="<table><thead>\n",t&&(e.s+=t.s),e.s+="</thead><tbody>\n",r&&(e.s+=r.s),e.s+="</tbody></table>\n"}function Z(e,t,r){e.s+="<tr>\n",t&&(e.s+=t.s),e.s+="</tr>\n"}function z(e,t,r,n,o){switch(e.s+=r&Ne?"<th":"<td",o>1&&(e.s+=' colspan="'+o+'" '),r&Be){case He:e.s+=' align="center">';break;case ze:e.s+=' align="left">';break;case Pe:e.s+=' align="right">';break;default:e.s+=">"}t&&(e.s+=t.s),e.s+=r&Ne?"</th>\n":"</td>\n"}function P(e,t,r,n){return t&&t.s.length&&(0==(n.flags&Me)||w(t.s)||r==ye)?(e.s+='<a href="',r==ye&&(e.s+="mailto:"),v(e,t.s.slice(0)),n.link_attributes?(e.s+='"',n.link_attributes(e,t,n),e.s+=">"):e.s+='">',0==t.s.indexOf("mailto:")?b(e,t.s.slice(7),!1):b(e,t.s,!1),e.s+="</a>",1):0}function H(e,t,r){return e.s+="<code>",t&&b(e,t.s,!1),e.s+="</code>",1}function B(e,t,r){return t&&t.s.length?(e.s+="<strong>"+t.s+"</strong>",1):0}function N(e,t,r){return t&&t.s.length?(e.s+="<em>"+t.s+"</em>",1):0}function K(e,t,r,n,o){return t&&t.s.length?(e.s+='<img src="',v(e,t.s),e.s+='" alt="',n&&n.s.length&&b(e,n.s,!1),r&&r.s.length&&(e.s+='" title="',b(e,r.s,!1)),e.s+=o.flags&Re?'"/>':'">',1):0}function q(e,t){return e.s+=t.flags&Re?"<br/>\n":"<br>\n",1}function F(e,t,r,n,o){return null==t||0==(o.flags&Me)||w(t.s)?(e.s+='<a href="',t&&t.s.length&&v(e,t.s),r&&r.s.length&&(e.s+='" title="',b(e,r.s,!1)),o.link_attributes?(e.s+='"',o.link_attributes(e,t,o),e.s+=">"):e.s+='">',n&&n.s.length&&(e.s+=n.s),e.s+="</a>",1):0}function X(e,t,r,n,o,s){var a,l,i,c,u,d=0,f=0,h=0,g=0,p=0;if(e.s+="<",s!=Fe){e.s+=n;var m=1+n.length;for(i=new Xe,c=new Xe;m<t.s.length&&!h;m++){switch(h=0,p=0,g=0,u=t.s[m]){case">":h=1;break;case"'":case'"':f?d?d==u?(d=0,g=1):c.s+=u:d=u:p=1;break;case" ":d?c.s+=" ":p=1;break;case"=":if(f){p=1;break}f=1;break;default:(f&&d||!f)&&(f?c.s+=u:i.s+=u)}if(g){var v=0;for(l=0;o[l];l++)if(o[l].length==i.s.length){for(a=0;a<i.s.length&&o[l][a].toLowerCase()==i.s[a].toLowerCase();a++);if(a==i.s.length){v=1;break}}v&&c.s.length&&i.s.length&&(e.s+=" ",b(e,i.s,!1),e.s+='="',b(e,c.s,!1),e.s+='"'),p=1}p&&(f=0,d=0,i=new Xe,c=new Xe)}e.s+=">"}else e.s+="/"+n+">"}function W(e,t,r){var n=r.html_element_whitelist;if(0!=(r.flags&Ze)&&n)for(var o=0;n[o];o++){var s=u(t.s,n[o]);if(s!=Ke)return X(e,t,0,n[o],r.html_attr_whitelist,s),1}return 0!=(r.flags&Ue)?(b(e,t.s,!1),1):(0!=(r.flags&$e)||0!=(r.flags&Ae)&&u(t.s,"style")||0!=(r.flags&Ee)&&u(t.s,"a")||0!=(r.flags&Oe)&&u(t.s,"img")||(e.s+=t.s),1)}function Y(e,t,r){return t&&t.s.length?(e.s+="<strong><em>"+t.s+"</em></strong>",1):0}function G(e,t,r){return t&&t.s.length?(e.s+="<del>"+t.s+"</del>",1):0}function V(e,t,r){return t&&t.s.length?(e.s+="<sup>"+t.s+"</sup>",1):0}function J(e,t,r){t&&b(e,t.s,!1)}function Q(e,t,r,n){if(0==n.tocData.currentLevel&&(e.s+='<div class="toc">\n',n.tocData.levelOffset=r-1),(r-=n.tocData.levelOffset)>n.tocData.currentLevel)for(;r>n.tocData.currentLevel;)e.s+="<ul>\n<li>\n",n.tocData.currentLevel++;else if(r<n.tocData.currentLevel){for(e.s+="</li>\n";r<n.tocData.currentLevel;)e.s+="</ul>\n</li>\n",n.tocData.currentLevel--;e.s+="<li>\n"}else e.s+="</li>\n<li>\n";e.s+='<a href="#',n.toc_id_prefix&&(e.s+=n.toc_id_prefix),e.s+="toc_"+n.tocData.headerCount+++'">',t&&b(e,t.s,!1),e.s+="</a>\n"}function ee(e,t,r,n,o){return n&&n.s&&(e.s+=n.s),1}function te(e,t){t.tocData={headerCount:0,currentLevel:0,levelOffset:0}}function re(e,t){for(var r=!1;t.tocData.currentLevel>0;)e.s+="</li>\n</ul>\n",t.tocData.currentLevel--,r=!0;r&&(e.s+="</div>\n"),te(0,t)}y.prototype={blockcode:null,blockquote:null,blockhtml:null,header:null,hrule:null,list:null,listitem:null,paragraph:null,table:null,table_row:null,table_cell:null,autolink:null,codespan:null,double_emphasis:null,emphasis:null,image:null,linebreak:null,link:null,raw_html_tag:null,triple_emphasis:null,strikethrough:null,superscript:null,entity:null,normal_text:null,doc_header:null,doc_footer:null},e.createCustomRenderer=function(e,t){return new S(e,t)},e.defaultRenderState=j,e.getRedditRenderer=C,e.getTocRenderer=function(){var e=j();return e.flags=Ie|$e,new S(L(),e)},e.createCustomCallbacks=function(e){return new y(e)},e.getRedditCallbacks=T,e.getTocCallbacks=L;var ne=[null,function(e,r,n,o,s){var a,l=n.slice(o),i=l.length,c=l[0];return i>2&&l[1]!=c?"~"==c||t(l[1])||0==(a=et(e,r,l,c))?0:a+1:l.length>3&&l[1]==c&&l[2]!=c?t(l[2])||0==(a=tt(e,r,l,c))?0:a+2:l.length>4&&l[1]==c&&l[2]==c&&l[3]!=c?"~"==c||t(l[3])||0==(a=function(e,r,n,o){var s,a,l=n.slice(3),i=0;for(;i<l.length;){if(!(s=Qe(l.slice(i),o)))return 0;if(l[i+=s]==o&&!t(l[i-1])){if(i+2<l.length&&l[i+1]==o&&l[i+2]==o&&r.callbacks.triple_emphasis){var c=new Xe;return r.spanStack.push(c),ct(c,r,l.slice(0,i)),a=r.callbacks.triple_emphasis(e,c,r.context),r.spanStack.pop(),a?i+3:0}return i+1<l.length&&l[i+1]==o?(s=et(e,r,n,o))?s-2:0:(s=tt(e,r,n,o))?s-1:0}}return 0}(e,r,l,c))?0:a+3:0},function(e,t,r,n,o){for(var s,a,l,i,c=r.slice(n),u=0;u<c.length&&"`"==c[u];)u++;for(a=0,s=u;s<c.length&&a<u;s++)"`"==c[s]?a++:a=0;if(a<u&&s>=c.length)return 0;for(l=u;l<s&&" "==c[l];)l++;for(i=s-u;i>u&&" "==c[i-1];)i--;if(l<i){var d=new Xe(c.slice(l,i));t.callbacks.codespan(e,d,t.context)||(s=0)}else t.callbacks.codespan(e,null,t.context)||(s=0);return s},function(e,t,r,n,o){if(r.slice(n),o<2||" "!=r[n-1]||" "!=r[n-2])return 0;for(var s=e.s.length;s&&" "==e.s[s-1];)s--;return e.s=e.s.slice(0,s),t.callbacks.linebreak(e,t.context)?1:0},function(e,r,n,o,s){var a,l,i=n.slice(o),c=s&&"!"==n[o-1],u=1,f=0,h=0,g=0,p=0,b=null,m=null,v=null,k=null,x=r.spanStack.length,w=0,_=0,y=0,S=0;function j(){return r.spanStack.length=x,_?u:0}if(c&&!r.callbacks.image||!c&&!r.callbacks.link)return j();for(a=1;u<i.length;u++)if("\n"==i[u])w=1;else{if("\\"==i[u-1])continue;if("["==i[u])a++;else if("]"==i[u]&&--a<=0)break}if(u>=i.length)return j();for(l=u,u++;u<i.length&&t(i[u]);)u++;if(u<i.length&&"("==i[u]){for(u++;u<i.length&&t(i[u]);)u++;for(f=u;u<i.length;)if("\\"==i[u])u+=2;else{if(")"==i[u])break;if(u>=1&&t(i[u-1])&&("'"==i[u]||'"'==i[u]))break;u++}if(u>=i.length)return j();if(h=u,"'"==i[u]||'"'==i[u]){for(S=i[u],y=1,g=++u;u<i.length;)if("\\"==i[u])u+=2;else if(i[u]==S)y=0,u++;else{if(")"==i[u]&&!y)break;u++}if(u>=i.length)return j();for(p=u-1;p>g&&t(i[p]);)p--;"'"!=i[p]&&'"'!=i[p]&&(g=p=0,h=u)}for(;h>f&&t(i[h-1]);)h--;"<"==i[f]&&f++,">"==i[h-1]&&h--,h>f&&(m=new Xe,r.spanStack.push(m),m.s+=i.slice(f,h)),p>g&&(v=new Xe,r.spanStack.push(v),v.s+=i.slice(g,p)),u++}else if(u<i.length&&"["==i[u]){var C=new Xe,T=null;for(f=++u;u<i.length&&"]"!=i[u];)u++;if(u>=i.length)return j();if(f==(h=u))if(w){var L=new Xe;for(r.spanStack.push(L),$=1;$<l;$++)"\n"!=i[$]?L.s+=i[$]:" "!=i[$-1]&&(L.s+=" ");C.s=L.s}else C.s=i.slice(1);else C.s=i.slice(f,h);if(!(T=r.refs[C.s]))return j();m=T.link,v=T.title,u++}else{C=new Xe,T=null;if(w){var $;L=new Xe;for(r.spanStack.push(L),$=1;$<l;$++)"\n"!=i[$]?L.s+=i[$]:" "!=i[$-1]&&(L.s+=" ");C.s=L.s}else C.s=i.slice(1,l);if(!(T=r.refs[C.s]))return j();m=T.link,v=T.title,u=l+1}return l>1&&(b=new Xe,r.spanStack.push(b),c?b.s+=i.slice(1,l):(r.inLinkBody=1,ct(b,r,i.slice(1,l)),r.inLinkBody=0)),m?(k=new Xe,r.spanStack.push(k),d(k,m),c?(e.s.length&&"!"==e.s[e.s.length-1]&&(e.s=e.s.slice(0,-1)),_=r.callbacks.image(e,k,v,b,r.context)):_=r.callbacks.link(e,k,v,b,r.context),j()):j()},function(e,t,r,o,s){var a=r.slice(o),l={p:we},i=function(e,t){var r,o;if(e.length<3)return 0;if("<"!=e[0])return 0;if(r="/"==e[1]?2:1,!n(e[r]))return 0;t.p=we;for(;r<e.length&&(n(e[r])||"."==e[r]||"+"==e[r]||"-"==e[r]);)r++;if(r>1&&"@"==e[r]&&0!=(o=function(e){var t=0,r=0;for(t=0;t<e.length;++t)if(!n(e[t]))switch(e[t]){case"@":r++;case"-":case".":case"_":break;case">":return 1==r?t+1:0;default:return 0}return 0}(e.slice(r))))return t.p=ye,r+o;r>2&&":"==e[r]&&(t.p=_e,r++);if(r>=e.length)t.p=we;else if(t.p){for(o=r;r<e.length;)if("\\"==e[r])r+=2;else{if(">"==e[r]||"'"==e[r]||'"'==e[r]||" "==e[r]||"\n"==e[r])break;r++}if(r>=e.length)return 0;if(r>o&&">"==e[r])return r+1;t.p=we}for(;r<e.length&&">"!=e[r];)r++;return r>=e.length?0:r+1}(a,l),c=new Xe(a.slice(0,i)),u=0;if(i>2)if(t.callbacks.autolink&&l.p!=we){var f=new Xe;t.spanStack.push(f),c.s=a.substr(1,i-2),d(f,c),u=t.callbacks.autolink(e,f,l.p,t.context),t.spanStack.pop()}else t.callbacks.raw_html_tag&&(u=t.callbacks.raw_html_tag(e,c,t.context));return u?i:0},function(e,t,r,n,o){var s=r.slice(n),a=new Xe;if(s.length>1){if(-1=="\\`*_{}[]()#+-.!:|&<>/^~".indexOf(s[1]))return 0;t.callbacks.normal_text?(a.s=s[1],t.callbacks.normal_text(e,a,t.context)):e.s+=s[1]}else 1==s.length&&(e.s+=s[0]);return 2},function(e,t,r,o,l){var i,c,u=r.slice(o),d=1,g=!1,p=!1,b=new Xe;for(d<u.length&&"#"===u[d]&&(g=!0,d++),d<u.length&&g&&"x"===u[d].toLowerCase()&&(p=!0,d++),i=d;d<u.length;){var m=u[d];if(p){if(!a(m))break}else if(g){if(!s(m))break}else if(!n(m))break;d++}if(!(d>i&&d<u.length&&";"===u[d]))return 0;if(d++,g&&undefined-i>7)return 0;if(g){if(c=p?16:10,!function(e){return e>8&&11!==e&&12!==e&&(e<14||e>31)&&(e<55296||e>57343)&&65534!==e&&65535!==e&&e<=f}(parseInt(u.slice(i),c)))return 0}else if(-1===h.indexOf(u.slice(0,d)))return 0;return t.callbacks.entity?(b.s=u.slice(0,d),t.callbacks.entity(e,b,t.context)):e.s+=u.slice(0,d),d},function(e,t,n,s,a){var l,i,c=n.slice(s),u={p:null};return!t.callbacks.autolink||t.inLinkBody?0:(l=new Xe,t.spanStack.push(l),(i=function(e,t,n,s,a,l,i){var c,u,d=n.slice(s),f=0;if(l<4||"/"!=n[s+1]||"/"!=n[s+2])return 0;for(;f<a&&o(n[s-f-1]);)f++;if(!w(n.substr(s-f,l+f)))return 0;if(c=3,0==(u=x(d.slice(c),i&xe)))return 0;for(c+=u;c<l&&!r(n[s+c]);)c++;return 0==(c=k(n,c,s))?0:(t.s+=n.substr(s-f,c+f),e.p=f,c)}(u,l,n,s,a,c.length,0))>0&&(u.p>0&&e.truncate(e.s.length-u.p),t.callbacks.autolink(e,l,_e,t.context)),t.spanStack.pop(),i)},function(e,t,r,o,s){var a,l,i=r.slice(o),c={p:null};return!t.callbacks.autolink||t.inLinkBody?0:(a=new Xe,t.spanStack.push(a),(l=function(e,t,r,o,s,a,l){r.slice(o);var i,c,u=0,d=0;for(c=0;c<s&&"\0"!=(f=r[o-c-1])&&(n(f)||-1!=".+-_".indexOf(f));++c);if(0==c)return 0;for(i=0;i<a;++i){var f;if(!n(f=r[o+i]))if("@"==f)u++;else if("."==f&&i<a-1)d++;else if("-"!=f&&"_"!=f)break}return i<2||1!=u||0==d||0==(i=k(r,i,o))?0:(t.s+=r.substr(o-c,i+c),e.p=c,i)}(c,a,r,o,s,i.length))>0&&(c.p>0&&e.truncate(e.s.length-c.p),t.callbacks.autolink(e,a,ye,t.context)),t.spanStack.pop(),l)},function(e,t,n,o,s){var a,i,c=n.slice(o),u=null,d=null,f={p:null};return!t.callbacks.link||t.inLinkBody?0:(a=new Xe,t.spanStack.push(a),(i=function(e,t,n,o,s,a,i){var c,u=n.slice(o);if(s>0&&!l(n[o-1])&&!r(n[o-1]))return 0;if(a<4||"www."!=u.slice(0,4))return 0;if(0==(c=x(u,0)))return 0;for(;c<a&&!r(u[c]);)c++;return 0==(c=k(n,c,o))?0:(t.s+=u.slice(0,c),e.p=0,c)}(f,a,n,o,s,c.length))>0&&(u=new Xe,t.spanStack.push(u),u.s+="http://",u.s+=a.s,f.p>0&&e.truncate(e.s.length-f.p),t.callbacks.normal_text?(d=new Xe,t.spanStack.push(d),t.callbacks.normal_text(d,a,t.context),t.callbacks.link(e,u,null,d,t.context),t.spanStack.pop()):t.callbacks.link(e,u,null,a,t.context),t.spanStack.pop()),t.spanStack.pop(),i)},function(e,t,r,o,s){var a,l=r.slice(o),i=0,c={p:null},u={p:null};if(!t.callbacks.autolink||t.inLinkBody)return 0;if(a=new Xe,t.spanStack.push(a),0===(i=function(e,t,r,o,s,a,l){var i=r.slice(o),c=0,u=!1,d=_(r,o,s,a,"r");if(!d)return 0;c=1,"all-"==i.substr(c,4).toLowerCase()&&(u=!0);do{var f=c,h=24;if(a>=c+10&&"reddit.com"==i.substr(c,10).toLowerCase())c+=10,h=10;else{if(a>c+2&&"t:"==i.substr(c,2)&&(c+=2),!n(i[c]))return 0;c+=1}for(;c<a&&(n(i[c])||"_"==i[c]);)c++;if(c-f<2||c-f>h)return 0}while(c<a&&("+"==i[c]||u&&"-"==i[c])&&c++);if(c<a&&"/"==i[c])for(;c<a&&(n(i[c])||"_"==i[c]||"/"==i[c]||"-"==i[c]);)c++;var g=o-d;return t.s+=r.slice(g,g+c+d),l.p=1==d,e.p=d,c}(c,a,r,o,s,l.length,u))&&(i=function(e,t,r,o,s,a,l){var i=r.slice(o),c=0;if(!(a<3)){var u=_(r,o,s,a,"u");if(!u)return 0;if(!n(i[c=1])&&"_"!=i[c]&&"-"!=i[c])return 0;for(c+=1;c<a&&(n(i[c])||"_"==i[c]||"/"==i[c]||"-"==i[c]);)c++;var d=o-u;return t.s+=r.slice(d,d+c+u),l.p=1==u,e.p=u,c}}(c,a,r,o,s,l.length,u)),i>0){var d=new Xe;if(t.spanStack.push(d),u.p&&(d.s+="/"),d.s+=a.s,c.p>0&&e.truncate(e.s.length-c.p),t.callbacks.normal_text){var f=new Xe;t.spanStack.push(f),t.callbacks.normal_text(f,a,t.context),t.callbacks.link(e,d,null,f,t.context),t.spanStack.pop()}else t.callbacks.link(e,d,null,a,t.context);t.spanStack.pop()}return t.spanStack.pop(),i},function(e,r,n,o,s){var a,l,i,c=n.slice(o),u=c.length;if(!r.callbacks.superscript)return 0;if(u<2)return 0;if("("==c[1]){for(a=l=2;l<u&&")"!=c[l]&&"\\"!=c[l-1];)l++;if(l==u)return 0}else for(a=l=1;l<u&&!t(c[l]);)l++;return l-a==0?2==a?3:0:(i=new Xe,r.spanStack.push(i),ct(i,r,c.slice(a,l)),r.callbacks.superscript(e,i,r.context),r.spanStack.pop(),2==a?l+1:l)}],oe=1,se=2,ae=8,le=0,ie=(le++,le++),ce=le++,ue=le++,de=le++,fe=le++,he=le++,ge=le++,pe=le++,be=le++,me=le++,ve=le++,ke=le++,xe=1;le=0;var we=le++,_e=le++,ye=le++,Se=1,je=2,Ce=4,Te=64,Le=256,$e=1,Ae=2,Oe=4,Ee=8,Me=32,Ie=64,De=128,Re=256,Ue=512,Ze=1024,ze=1,Pe=2,He=3,Be=3,Ne=4,Ke=0,qe=1,Fe=2;function Xe(e){this.s=e||""}function We(e,t){if(this.s=e,t>=e.length||t<0)throw new RangeError("char * offset out of bounds");this.offset=t}function Ye(){this.spanStack=[],this.blockStack=[],this.extensions=152|Se|je|je;var e=C();this.context=e.context,this.callbacks=e.callbacks,this.inLinkBody=0,this.activeChars={},this.refs={},this.nestingLimit=16,this.maxTableCols=64}function Ge(e){var t;for(t=0;t<e.length&&"\n"!=e[t];t++)if(" "!=e[t])return 0;return t+1}function Ve(e){var t,r=0,n=0;if(e.length<3)return 0;if(" "==e[0]&&(r++," "==e[1]&&(r++," "==e[2]&&r++)),r+2>=e.length||"*"!=e[r]&&"-"!=e[r]&&"_"!=e[r])return 0;for(t=e[r];r<e.length&&"\n"!=e[r];){if(e[r]==t)n++;else if(" "!=e[r])return 0;r++}return n>=3}function Je(e,r){var n,o=0,s=0;if(o=function(e){var t,r=0,n=0;if(e.length<3)return 0;if(" "==e[0]&&(r++," "==e[1]&&(r++," "==e[2]&&r++)),r+2>=e.length||"~"!=e[r]&&"`"!=e[r])return 0;for(t=e[r];r<e.length&&e[r]==t;)n++,r++;return n<3?0:r}(e),0==o)return 0;for(;o<e.length&&" "==e[o];)o++;if(n=o,o<e.length&&"{"==e[o]){for(o++,n++;o<e.length&&"}"!=e[o]&&"\n"!=e[o];)s++,o++;if(o==e.length||"}"!=e[o])return 0;for(;s>0&&t(e[n+0]);)n++,s--;for(;s>0&&t(e[n+s-1]);)s--;o++}else for(;o<e.length&&!t(e[o]);)s++,o++;for(r&&(r.s=e.substr(n,s));o<e.length&&"\n"!=e[o];){if(!t(e[o]))return 0;o++}return o+1}function Qe(e,t){for(var r=1;r<e.length;){for(;r<e.length&&e[r]!=t&&"`"!=e[r]&&"["!=e[r];)r++;if(r==e.length)return 0;if(e[r]==t)return r;if(r&&"\\"==e[r-1])r++;else if("`"==e[r]){for(var n,o=0,s=0;r<e.length&&"`"==e[r];)r++,o++;if(r>=e.length)return 0;for(n=0;r<e.length&&n<o;)s||e[r]!=t||(s=r),"`"==e[r]?n++:n=0,r++;if(r>=e.length)return s}else if("["==e[r]){var a;s=0;for(r++;r<e.length&&"]"!=e[r];)s||e[r]!=t||(s=r),r++;for(r++;r<e.length&&(" "==e[r]||"\n"==e[r]);)r++;if(r>=e.length)return s;switch(e[r]){case"[":a="]";break;case"(":a=")";break;default:if(s)return s;continue}for(r++;r<e.length&&e[r]!=a;)s||e[r]!=t||(s=r),r++;if(r>=e.length)return s;r++}}return 0}function et(e,r,n,o){var s,a,i=n.slice(1),c=0;if(!r.callbacks.emphasis)return 0;for(i.length>1&&i[0]==o&&i[1]==o&&(c=1);c<i.length;){if(!(s=Qe(i.slice(c),o)))return 0;if((c+=s)>=i.length)return 0;if(i[c]==o&&!t(i[c-1])){if(r.extensions&Se&&"_"==o&&c+1!=i.length&&!t(i[c+1])&&!l(i[c+1]))continue;var u=new Xe;return r.spanStack.push(u),ct(u,r,i.slice(0,c)),a=r.callbacks.emphasis(e,u,r.context),r.spanStack.pop(),a?c+1:0}}return 0}function tt(e,r,n,o){var s,a,l=n.slice(2),i=0,c="~"==o?r.callbacks.strikethrough:r.callbacks.double_emphasis;if(!c)return 0;for(;i<l.length;){if(!(s=Qe(l.slice(i),o)))return 0;if((i+=s)+1<l.length&&l[i]==o&&l[i+1]==o&&i&&!t(l[i-1])){var u=new Xe;return r.spanStack.push(u),ct(u,r,l.slice(0,i)),a=c(e,u,r.context),r.spanStack.pop(),a?i+2:0}i++}return 0}function rt(e,t){if("#"!=t[0])return!1;if(e.extensions&Te){for(var r=0;r<t.length&&r<6&&"#"==t[r];)r++;if(r<t.length&&" "!=t[r])return!1}return!0}function nt(e){var t=0,r=e.length;if("="==e[t]){for(t=1;t<r&&"="==e[t];t++);for(;t<r&&" "==e[t];)t++;return t>=r||"\n"==e[t]?1:0}if("-"==e[t]){for(t=1;t<r&&"-"==e[t];t++);for(;t<r&&" "==e[t];)t++;return t>=r||"\n"==e[t]?2:0}return 0}function ot(e){for(var t=e.length,r=0;r<t&&"\n"!=e[r];)r++;return++r>=t?0:nt(e.slice(r))}function st(e){var t=0,r=e.length;return t<r&&" "==e[t]&&t++,t<r&&" "==e[t]&&t++,t<r&&" "==e[t]&&t++,t<r&&">"==e[t]?t+1<r&&" "==e[t+1]?t+2:t+1:0}function at(e){return e.length>3&&" "==e[0]&&" "==e[1]&&" "==e[2]&&" "==e[3]?4:0}function lt(e){var t=e.length,r=0;if(r<t&&" "==e[r]&&r++,r<t&&" "==e[r]&&r++,r<t&&" "==e[r]&&r++,r>=t||e[r]<"0"||e[r]>"9")return 0;for(;r<t&&e[r]>="0"&&e[r]<="9";)r++;return r+1>=t||"."!=e[r]||" "!=e[r+1]||ot(e.slice(r))?0:r+2}function it(e){var t=e.length,r=0;return r<t&&" "==e[r]&&r++,r<t&&" "==e[r]&&r++,r<t&&" "==e[r]&&r++,r+1>=t||"*"!=e[r]&&"+"!=e[r]&&"-"!=e[r]||" "!=e[r+1]||ot(e.slice(r))?0:r+2}function ct(e,t,r){var n=0,o=0,s=0,a=0,l=new Xe;if(!(t.spanStack.length+t.blockStack.length>t.nestingLimit))for(;n<r.length;){for(;o<r.length&&!(a=t.activeChars[r[o]]);)o++;if(t.callbacks.normal_text?(l.s=r.slice(n,o),t.callbacks.normal_text(e,l,t.context)):e.s+=r.slice(n,o),o>=r.length)break;n=o,(o=ne[a](e,t,r,n,n-s))?s=o=n+=o:o=n+1}}function ut(e,t,r){for(var n,o,s,a=0;a<r.length&&a<6&&"#"==r[a];)a++;for(n=a;n<r.length&&" "==r[n];n++);for(o=n;o<r.length&&"\n"!=r[o];o++);for(s=o;o&&"#"==r[o-1];)o--;for(;o&&" "==r[o-1];)o--;if(o>n){var l=new Xe;t.spanStack.push(l),ct(l,t,r.slice(n,o)),t.callbacks.header&&t.callbacks.header(e,l,a,t.context),t.spanStack.pop()}return s}function dt(e,t,r){var n,o;return e.length+3>=r.length||r.slice(2).toLowerCase()!=e||">"!=r[e.length+2]?0:(o=0,(n=e.length+3)<r.length&&0==(o=Ge(r.slice(n)))?0:(n+=o,o=0,n<r.length&&(o=Ge(r.slice(n))),n+o))}function ft(e,t,r,n){var o,s,a,l=0,i=null,c=new Xe(r);if(r.length<2||"<"!=r[0])return 0;for(o=1;o<r.length&&">"!=r[o]&&" "!=r[o];)o++;if(o<r.length&&(a=r.slice(1),i=-1!=["p","dl","div","math","table","ul","del","form","blockquote","figure","ol","fieldset","h1","h6","pre","script","h5","noscript","style","iframe","h4","ins","h3","h2"].indexOf(a.toLowerCase())?a.toLowerCase():""),!i){if(r.length>5&&"!"==r[1]&&"-"==r[2]&&"-"==r[3]){for(o=5;o<r.length&&("-"!=r[o-2]||"-"!=r[o-1]||">"!=r[o]);)o++;if(++o<size&&(l=Ge(r.slice(o))),l)return c.s=r.slice(0,o+l),n&&t.callbacks.blockhtml&&t.callbacks.blockhtml(e,c,t.context),c.s.length}if(r.length>4&&("h"==r[1]||"H"==r[1])&&("r"==r[2]||"R"==r[2])){for(o=3;o<r.length&&">"!=r[o];)o++;if(o+1<r.length&&(o++,l=Ge(r.slice(o))))return c.s=r.slice(0,o+l),n&&t.callbacks.blockhtml&&t.callbacks.blockhtml(e,c,t.context),c.s.length}return 0}if(o=1,s=0,"ins"!=i&&"del"!=i){var u=i.length;for(o=1;o<r.length;){for(o++;o<r.length&&("<"!=r[o-1]||"/"!=r[o]);)o++;if(o+2+u>=r.length)break;if(l=dt(tag,0,r.slice(o-1))){o+=l-1,s=1;break}}}return s?(c.s=c.s.slice(0,o),n&&t.callbacks.blockhtml&&t.callbacks.blockhtml(e,c,t.context),o):0}function ht(e,t,r){var n,o,s=r.length,a=0,l="",i=new Xe;for(t.blockStack.push(i),n=0;n<s;){for(a=n+1;a<s&&"\n"!=r[a-1];a++);if(o=st(r.slice(n,a)))n+=o;else if(Ge(r.slice(n,a))&&(a>=s||0==st(r.slice(a))&&!Ge(r.slice(a))))break;n<a&&(l+=r.slice(n,a),a-n),n=a}return wt(i,t,l),t.callbacks.blockquote&&t.callbacks.blockquote(e,i,t.context),t.blockStack.pop(),a}function gt(e,t,r){for(var o=0,s=0,a=0,l=r.length,i=new Xe(r);o<l;){for(s=o+1;s<l&&"\n"!=r[s-1];s++);if(0!=st(r.slice(o,s))){s=o;break}var c=r.slice(o);if(Ge(c)||0!=(a=nt(c)))break;if(Ge(c))break;if(0!=(a=nt(c)))break;if(rt(t,c)||Ve(c)||st(c)){s=o;break}if(t.extensions&Le&&!n(r[o])){if(lt(c)||it(c)){s=o;break}if("<"==r[o]&&t.callbacks.blockhtml&&ft(e,t,c,0)){s=o;break}if(0!=(t.extensions&&Ce)&&0!=Je(c,null)){s=o;break}}o=s}for(var u=o;u&&"\n"==r[u-1];)u--;if(i.s=i.s.slice(0,u),a){var d;if(i.size){var f;for(o=i.s.length;u&&"\n"!=r[u];)u-=1;for(f=u+1;u&&"\n"==r[u-1];)u-=1;if(i.s=i.s.slice(0,u),u>0){h=new Xe;t.blockStack.push(h),ct(h,t,i.s),t.callbacks.paragraph&&t.callbacks.paragraph(e,h,t.context),t.blockStack.pop(),i.s=i.s.slice(f,o)}else i.s=i.s.slice(0,o)}d=new Xe,t.spanStack.push(d),ct(d,t,i.s),t.callbacks.header&&t.callbacks.header(e,d,a,t.context),t.spanStack.pop()}else{var h=new Xe;t.blockStack.push(h),ct(h,t,i.s),t.callbacks.paragraph&&t.callbacks.paragraph(e,h,t.context),t.blockStack.pop()}return s}function pt(e,t,r){var n,o,s=null,a=new Xe;if(0==(n=Je(r,a)))return 0;for(s=new Xe,t.blockStack.push(s);n<r.length;){var l,i=new Xe;if(0!=(l=Je(r.slice(n),i))&&0==i.s.length){n+=l;break}for(o=n+1;o<r.length&&"\n"!=r[o-1];o++);if(n<o){var c=r.slice(n,o);Ge(c)?s.s+="\n":s.s+=c}n=o}return s.s.length&&"\n"!=s.s[s.s.length-1]&&(s.s+="\n"),t.callbacks.blockcode&&t.callbacks.blockcode(e,s,a.s.length?a:null,t.context),t.blockStack.pop(),n}function bt(e,t,r){var n,o,s,a=r.length,l=null;for(t.blockStack.push(l=new Xe),n=0;n<a;){for(o=n+1;o<a&&"\n"!=r[o-1];o++);if(s=at(r.slice(n,o)))n+=s;else if(!Ge(r.slice(n,o)))break;n<o&&(Ge(r.slice(n,o))?l.s+="\n":l.s+=r.slice(n,o)),n=o}for(var i=l.s.length;i&&"\n"==l.s[i-1];)i-=1;return l.s=l.s.slice(0,i),l.s+="\n",t.callbacks.blockcode&&t.callbacks.blockcode(e,l,null,t.context),t.blockStack.pop(),n}function mt(e,t,r,n){for(var o,s,a,l,i=r.length,c=null,u=0,d=0,f=0,h=0,g=0,p=0;f<3&&f<i&&" "==r[f];)f++;if((u=it(r))||(u=lt(r)),!u)return 0;for(s=u;s<i&&"\n"!=r[s-1];)s++;for(t.spanStack.push(c=new Xe),t.spanStack.push(o=new Xe),c.s+=r.slice(u,s),u=s;u<i;){var b,m;for(s++;s<i&&"\n"!=r[s-1];)s++;if(Ge(r.slice(u,s)))h=1,u=s;else{for(l=0;l<4&&u+l<s&&" "==r[u+l];)l++;if(a=l,t.flags&Ce&&0!=Je(r.slice(u+l,s),null)&&(p=!p),p||(b=it(r.slice(u+l,s)),m=lt(r.slice(u+l,s))),h&&(n.p&oe&&b||!(n.p&oe)&&m)){n.p|=ae;break}if(b&&!Ve(r.slice(u+l,s))||m){if(h&&(g=1),a==f)break;d||(d=c.s.length)}else{if(h&&0==a){n.p|=ae;break}h&&(c.s+="\n",g=1)}h=0,c.s+=r.slice(u+l,s),u=s}}return g&&(n.p|=se),n.p&se?d&&d<c.s.length?(wt(o,t,c.s.slice(0,d)),wt(o,t,c.s.slice(d))):wt(o,t,c.s):d&&d<c.s.length?(ct(o,t,c.s.slice(0,d)),wt(o,t,c.s.slice(d))):ct(o,t,c.s),t.callbacks.listitem&&t.callbacks.listitem(e,o,n.p,t.context),t.spanStack.pop(),t.spanStack.pop(),u}function vt(e,t,r,n){var o,s,a=r.length,l=0;for(t.blockStack.push(s=new Xe);l<a;){var i={p:n};if(o=mt(s,t,r.slice(l),i),n=i.p,l+=o,!o||n&ae)break}return t.callbacks.list&&t.callbacks.list(e,s,n,t.context),t.blockStack.pop(),l}function kt(e,r,n,o,s){var a,l,i,c=0;if(r.callbacks.table_cell&&r.callbacks.table_row){for(r.spanStack.push(i=new Xe),c<n.length&&"|"==n[c]&&c++,a=0;a<o.length&&c<n.length;++a){var u,d,f;for(r.spanStack.push(f=new Xe);c<n.length&&t(n[c]);)c++;for(u=c;c<n.length&&"|"!=n[c];)c++;for(d=c-1;d>u&&t(n[d]);)d--;ct(f,r,n.slice(u,1+d)),r.callbacks.table_cell(i,f,o[a]|s,r.context,0),r.spanStack.pop(),c++}if((l=o.length-a)>0){r.callbacks.table_cell(i,null,o[a]|s,r.context,l)}r.callbacks.table_row(e,i,r.context),r.spanStack.pop()}}function xt(e,r,n){var o,s,a,l={p:null};if(r.spanStack.push(s=new Xe),r.blockStack.push(a=new Xe),o=function(e,r,n,o){for(var s,a,l,i=0,c=0;i<n.length&&"\n"!=n[i];)"|"==n[i++]&&c++;if(i==n.length||0==c)return 0;for(a=i;a>0&&t(n[a-1]);)a--;if("|"==n[0]&&c--,a&&"|"==n[a-1]&&c--,c+1>r.maxTableCols)return 0;o.p=new Array(c+1);for(var u=0;u<o.p.length;u++)o.p[u]=0;for(++i<n.length&&"|"==n[i]&&i++,l=i;l<n.length&&"\n"!=n[l];)l++;for(s=0;s<o.p.length&&i<l;++s){for(var d=0;i<l&&" "==n[i];)i++;for(":"==n[i]&&(i++,o.p[s]|=ze,d++);i<l&&"-"==n[i];)i++,d++;for(i<l&&":"==n[i]&&(i++,o.p[s]|=Pe,d++);i<l&&" "==n[i];)i++;if(i<l&&"|"!=n[i])break;if(d<1)break;i++}return s<o.p.length?0:(kt(e,r,n.slice(0,a),o.p,Ne),l+1)}(s,r,n,l),o>0){for(;o<n.length;){var i,c=0;for(i=o;o<n.length&&"\n"!=n[o];)"|"==n[o++]&&c++;if(0==c||o==n.length){o=i;break}kt(a,r,n.slice(i,o),l.p,0),o++}r.callbacks.table&&r.callbacks.table(e,s,a,r.context)}return r.spanStack.pop(),r.blockStack.pop(),o}function wt(e,t,r){var n,o,s=0;if(!(t.spanStack.length+t.blockStack.length>t.nestingLimit))for(;s<r.length;)if(o=r.slice(s),r.length-s,rt(t,o))s+=ut(e,t,o);else if("<"==r[s]&&t.callbacks.blockhtml&&0!=(n=ft(e,t,o,1)))s+=n;else if(0!=(n=Ge(o)))s+=n;else if(Ve(o)){for(t.callbacks.hrule&&t.callbacks.hrule(e,t.context);s<r.length&&"\n"!=r[s];)s++;s++}else 0!=(t.extensions&Ce)&&0!=(n=pt(e,t,o))||0!=(t.extensions&je)&&0!=(n=xt(e,t,o))?s+=n:st(o)?s+=ht(e,t,o):at(o)?s+=bt(e,t,o):it(o)?s+=vt(e,t,o,0):lt(o)?s+=vt(e,t,o,oe):s+=gt(e,t,o)}function _t(e,t,r,n){var o,s,a,l,i,c,u,d=0;if(t+3>=r)return 0;if(" "==e[t]&&(d=1," "==e[t+1]&&(d=2," "==e[t+2]&&(d=3," "==e[t+3]))))return 0;if("["!=e[d+=t])return 0;for(o=++d;d<r&&"\n"!=e[d]&&"\r"!=e[d]&&"]"!=e[d];)d++;if(d>=r||"]"!=e[d])return 0;if(s=d,++d>=r||":"!=e[d])return 0;for(d++;d<r&&" "==e[d];)d++;for(d<r&&("\n"==e[d]||"\r"==e[d])&&++d<r&&"\r"==e[d]&&"\n"==e[d-1]&&d++;d<r&&" "==e[d];)d++;if(d>=r)return 0;for("<"==e[d]&&d++,a=d;d<r&&" "!=e[d]&&"\n"!=e[d]&&"\r"!=e[d];)d++;for(l=">"==e[d-1]?d-1:d;d<r&&" "==e[d];)d++;if(d<r&&"\n"!=e[d]&&"\r"!=e[d]&&"'"!=e[d]&&'"'!=e[d]&&"("!=e[d])return 0;if(u=0,(d>=r||"\r"==e[d]||"\n"==e[d])&&(u=d),d+1<r&&"\n"==e[d]&&"\r"==e[d+1]&&(u=d+1),u)for(d=u+1;d<r&&" "==e[d];)d++;if(i=c=0,d+1<r&&("'"==e[d]||'"'==e[d]||"("==e[d])){for(i=++d;d<r&&"\n"!=e[d]&&"\r"!=e[d];)d++;for(c=d+1<r&&"\n"==e[d]&&"\r"==e[d+1]?d+1:d,d-=1;d>i&&" "==e[d];)d-=1;d>i&&("'"==e[d]||'"'==e[d]||")"==e[d])&&(u=c,c=d)}if(!u||l==a)return 0;var f=e.slice(o,s),h=e.slice(a,l),g=null;return c>i&&(g=e.slice(i,c)),n.refs[f]={id:f,link:new Xe(h),title:new Xe(g)},u}function yt(e,t){for(var r=0,n=0;r<t.length;){for(var o=r;r<t.length&&"\t"!=t[r];)r++,n++;if(r>o&&(e.s+=t.slice(o,r)),r>=t.length)break;do{e.s+=" ",n++}while(n%4);r++}}Xe.prototype.truncate=function(e){if(this.s.length<e)throw new RangeError("Buffer smaller than desired size");if(e<0)throw new RangeError("Size argument is negative");this.s=this.s.slice(0,e)},We.prototype.getChar=function(e){var t=this.offset+e;if(t>=this.s.length||t<0)throw new RangeError("Character index out of bounds");return this.s.slice(t,t+1)},We.prototype.toString=function(){return this.s.slice(this.offset)},Ye.prototype.render=function(e){var t,r=new Xe,n=0;for(this.refs={};n<e.length;)if(t=_t(e,n,e.length,this))n=t;else{for(t=n;t<e.length&&"\n"!=e[t]&&"\r"!=e[t];)t++;for(t>n&&yt(r,e.slice(n,t));t<e.length&&("\n"==e[t]||"\r"==e[t]);)("\n"==e[t]||t+1<e.length&&"\n"!=e[t+1])&&(r.s+="\n"),t++;n=t}var o=new Xe;return this.callbacks.doc_header&&this.callbacks.doc_header(o,this.context),r.s.length&&("\n"!=r.s[r.s.length-1]&&"\r"!=r.s[r.s.length-1]&&(r.s+="\n"),wt(o,this,r.s)),this.callbacks.doc_footer&&this.callbacks.doc_footer(o,this.context),o.s},e.getParser=function(e,t,r,n){var o=new Ye;e&&(o.callbacks=e.callbacks),r&&(o.nestingLimit=r),r&&(o.maxTableCols=n),e&&(o.context=e.context),null!=t&&null!=t&&(o.extensions=t);var s=o.callbacks;return(s.emphasis||s.double_emphasis||s.triple_emphasis)&&(o.activeChars["*"]=ie,o.activeChars._=ie,16&o.extensions&&(o.activeChars["~"]=ie)),s.codespan&&(o.activeChars["`"]=ce),s.linebreak&&(o.activeChars["\n"]=ue),(s.image||s.link)&&(o.activeChars["["]=de),o.activeChars["<"]=fe,o.activeChars["\\"]=he,o.activeChars["&"]=ge,8&o.extensions&&(512&o.extensions||(o.activeChars["@"]=be),o.activeChars[":"]=pe,o.activeChars.w=me,o.activeChars["/"]=ve),128&o.extensions&&(o.activeChars["^"]=ke),o};var St=$e|Oe|Me|Ue|Re,jt=$e|Me|Ze|Ue|Re,Ct=["colspan","rowspan","cellspacing","cellpadding","scope"],Tt=["tr","th","td","table","tbody","thead","tfoot","caption"];e.DEFAULT_HTML_ELEMENT_WHITELIST=Tt,e.DEFAULT_HTML_ATTR_WHITELIST=Ct,e.DEFAULT_BODY_FLAGS=St,e.DEFAULT_WIKI_FLAGS=jt,e.HTML_SKIP_HTML=$e,e.HTML_SKIP_STYLE=Ae,e.HTML_SKIP_IMAGES=Oe,e.HTML_SKIP_LINKS=Ee,e.HTML_EXPAND_TABS=16,e.HTML_SAFELINK=Me,e.HTML_TOC=Ie,e.HTML_HARD_WRAP=De,e.HTML_USE_XHTML=Re,e.HTML_ESCAPE=Ue,e.HTML_ALLOW_ELEMENT_WHITELIST=Ze,e.MKDEXT_NO_INTRA_EMPHASIS=Se,e.MKDEXT_TABLES=je,e.MKDEXT_FENCED_CODE=Ce,e.MKDEXT_AUTOLINK=8,e.MKDEXT_STRIKETHROUGH=16,e.MKDEXT_SPACE_HEADERS=Te,e.MKDEXT_SUPERSCRIPT=128,e.MKDEXT_LAX_SPACING=Le,e.MKDEXT_NO_EMAIL_AUTOLINK=512,e.SD_AUTOLINK_SHORT_DOMAINS=xe,e.MKDA_NOT_AUTOLINK=we,e.MKDA_NORMAL=_e,e.MKDA_EMAIL=ye,"function"==typeof define&&define("snuownd",[],e)}((()=>{const e="undefined"!=typeof window?window:"undefined"!=typeof globalThis?globalThis:{};return e.SnuOwnd||(e.SnuOwnd={}),e.SnuOwnd})());const se=("undefined"!=typeof window?window:"undefined"!=typeof globalThis?globalThis:{}).SnuOwnd,ae=se.getParser(),le=se.getRedditRenderer();le.context.target="_blank";const ie=se.getParser(le),ce=(e,t=!1)=>(t?ie:ae).render((e||"").replace(/&amp;/g,"&").replace(/&gt;/g,">").replace(/&lt;/g,"<")).replace(/href="\//g,'href="https://www.reddit.com/'),ue=e=>"mod removed"===e?"removed":"user deleted"===e?"deleted":"approved"===e?"approved":"locked"===e?"locked":"unlocked"===e?"unlocked":"edited"===e?"edited":"default";function de({row:e,onResolve:t}){const r=(0,o.useMemo)((()=>"comment"===e.contentType?e.text?ce(e.text):"":e.body?ce(e.body):""),[e.text,e.body,e.contentType]),s="post"===e.contentType&&e.text,a=!r||""===r.trim()||"<p></p>"===r.trim();return(0,n.jsxs)(U,{children:[(0,n.jsxs)(Z,{children:[(0,n.jsx)(N,{variant:e.actionVariant,children:e.action}),(0,n.jsxs)("span",{style:{color:"var(--text-secondary)",fontSize:"0.9em"},children:[e.contentType," by ",(0,n.jsxs)(K,{children:["u/",e.user]}),e.subreddit?(0,n.jsxs)(n.Fragment,{children:[" ","in ",(0,n.jsxs)(q,{children:["r/",e.subreddit]})]}):null]})]}),(0,n.jsxs)(z,{children:[(0,n.jsxs)("span",{title:e.formattedObservedFull,children:["observed ",e.formattedObserved]}),"n/a"!==e.timeLength&&(0,n.jsxs)("span",{title:e.formattedCreated,children:[e.action," ",e.timeLength," after creation"]}),e.seenCount?(0,n.jsxs)("span",{children:["seen ",e.seenCount,"×"]}):null]}),s&&(0,n.jsx)(F,{children:e.text}),(0,n.jsx)(P,{children:a?(0,n.jsx)("span",{style:{color:"var(--text-muted)",fontStyle:"italic"},children:"(no body content stored)"}):(0,n.jsx)(X,{className:"md-body",dangerouslySetInnerHTML:{__html:r}})}),(0,n.jsxs)(H,{children:[e.needsResolve?(0,n.jsx)(D,{variant:"secondary",onClick:()=>t(e.id),children:"Open on Reddit ↗"}):(0,n.jsx)(E,{href:e.href,target:"_blank",rel:"noreferrer",children:"Open on Reddit ↗"}),e.id&&(0,n.jsx)(M,{href:`https://www.reveddit.com/info?id=${encodeURIComponent(e.id)}`,target:"_blank",rel:"noreferrer",children:"View on reveddit ↗"})]})]})}const fe=(0,s.Z)(U)`
  margin-bottom: ${S.lg};
  & h2 {
    margin: 0 0 ${S.sm} 0;
    font-size: 1.2em;
  }
  & p {
    margin: ${S.xs} 0;
    line-height: 1.6;
    color: var(--text-primary);
  }
  & ul {
    margin: ${S.sm} 0;
    padding-left: 1.4em;
    line-height: 1.8;
    color: var(--text-primary);
  }
`,he=s.Z.div`
  display: flex;
  gap: ${S.sm};
  align-items: center;
  margin-top: ${S.md};
  flex-wrap: wrap;
`,ge=()=>navigator.userAgent.includes("Edg/")?"Click the extensions icon in the toolbar, then pin reveddit real-time.":"Click the puzzle piece icon in the toolbar, then pin reveddit real-time.";function pe({currentUser:e,onDismiss:t}){return(0,n.jsxs)(fe,{children:[(0,n.jsxs)("h2",{children:["Monitoring is active",e?` for u/${e}`:""]}),(0,n.jsx)("p",{children:"reveddit real-time is now watching your Reddit comments and posts. You'll be notified whenever content is removed by moderators, reapproved, locked, or unlocked."}),(0,n.jsxs)("ul",{children:[(0,n.jsx)("li",{children:"The extension's toolbar icon displays a badge count of removed comments and posts you haven't viewed yet."}),(0,n.jsxs)("li",{children:[(0,n.jsx)("strong",{children:"Pin the extension to your toolbar"})," so you can always see this count. ",ge()]})]}),e&&(0,n.jsxs)("p",{children:["You can also view your"," ",(0,n.jsx)(E,{href:`https://www.reveddit.com/user/${e}?all=true`,target:"_blank",rel:"noreferrer",children:"reveddit.com user page"}),", which marks the removed comments and posts the extension finds."]}),(0,n.jsx)(he,{children:(0,n.jsx)(D,{variant:"secondary",onClick:t,children:"Got it"})})]})}function be({currentUser:e}){return(0,n.jsxs)(fe,{children:[(0,n.jsxs)("h2",{children:["Monitoring is active",e?` for u/${e}`:""]}),(0,n.jsx)("p",{children:"No removed or changed content has been observed yet. You'll be notified when any of your comments or posts are removed by moderators."}),(0,n.jsxs)("p",{children:["The extension's toolbar icon will display a count of removed items you haven't viewed. Pin the extension to your toolbar to always see it. ",ge()]}),e&&(0,n.jsxs)("p",{children:["You can also check your"," ",(0,n.jsx)(E,{href:`https://www.reveddit.com/user/${e}?all=true`,target:"_blank",rel:"noreferrer",children:"reveddit.com user page"}),", which marks the removed comments and posts the extension finds."]})]})}const me=s.Z.div`
    margin-top: ${S.lg};
    padding-top: ${S.md};
    border-top: 1px solid var(--border);
`,ve=s.Z.button`
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 0.85em;
    padding: ${S.xs} 0;
    &:hover { color: var(--text-primary); }
`,ke=s.Z.div`
    display: grid;
    grid-template-columns: auto auto 1fr auto;
    gap: 0;
    margin-top: ${S.sm};
    font-size: 0.82em;
    color: var(--text-secondary);
`,xe=s.Z.div`
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    padding: ${S.xs} ${S.sm};
    border-bottom: 1px solid var(--border);
`,we=s.Z.div`
    padding: ${S.xs} ${S.sm};
    border-bottom: 1px solid var(--border);
    word-break: break-all;
`,_e=s.Z.div`
    color: var(--text-muted);
    padding: ${S.sm} 0;
`;function ye({sectionRef:e,open:t,onToggle:r,entries:s}){return(0,n.jsxs)(me,{ref:e,children:[(0,n.jsxs)(ve,{onClick:()=>r(),children:[t?"▾":"▸"," Notification Log (",s.length,")"]}),t&&(0===s.length?(0,n.jsx)(_e,{children:"No notifications logged yet."}):(0,n.jsxs)(ke,{children:[(0,n.jsx)(xe,{children:"Time"}),(0,n.jsx)(xe,{children:"Type"}),(0,n.jsx)(xe,{children:"Message"}),(0,n.jsx)(xe,{children:"IDs"}),s.slice().reverse().map(((e,t)=>(0,n.jsxs)(o.Fragment,{children:[(0,n.jsx)(we,{children:new Date(e.ts).toLocaleString()}),(0,n.jsx)(we,{children:e.source}),(0,n.jsx)(we,{children:e.message}),(0,n.jsx)(we,{children:e.itemIds?.join(", ")})]},t)))]}))]})}const Se=new URLSearchParams(window.location.search),je=["removed","deleted","approved","locked","unlocked","edited"],Ce=(()=>{const e=Se.get("filter");return e?e.split(",").filter((e=>je.includes(e))):[]})(),Te=s.Z.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: ${S.lg};
  margin-bottom: ${S.lg};
  flex-wrap: wrap;
`,Le=s.Z.div`
  display: flex;
  gap: ${S.lg};
  align-items: baseline;
  flex-wrap: wrap;
`,$e=s.Z.div`
  display: flex;
  gap: ${S.sm};
  align-items: center;
  flex-wrap: wrap;
  & label {
    color: var(--text-secondary);
    font-size: 0.85em;
    display: flex;
    align-items: center;
    gap: 3px;
    cursor: pointer;
  }
`,Ae=s.Z.span`
  color: var(--text-secondary);
  font-size: 0.85em;
  font-weight: 500;
  margin-right: ${S.xs};
`,Oe=s.Z.button`
  background: none;
  border: none;
  padding: 0;
  color: var(--text-secondary);
  font-size: 0.85em;
  cursor: pointer;
  text-decoration: underline;
  &:hover { color: var(--link-hover); }
`,Ee=s.Z.button`
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: ${y.sm};
  color: var(--text-on-accent);
  font-size: 0.8em;
  cursor: pointer;
  padding: 4px 8px;
  &:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
  &:disabled { opacity: 0.4; cursor: default; }
`,Me=s.Z.p`
  text-align: center;
  color: var(--text-secondary);
  padding: ${S.xl};
`,Ie=s.Z.span`
  display: block;
  width: 48px;
  height: 48px;
  margin: 0 auto ${S.md};
  border: 4px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  @keyframes spin { to { transform: rotate(360deg); } }
`;const De=s.Z.div`
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: ${S.sm};
`,Re=s.Z.button`
    background: none;
    border: none;
    color: var(--link);
    cursor: pointer;
    font-size: 0.85em;
    padding: 0;
    text-decoration: none;
    &:hover { color: var(--link-hover); text-decoration: underline; }
`;!function(e){(0,w.createRoot)(document.getElementById("root")).render((0,n.jsxs)(n.Fragment,{children:[(0,n.jsx)(O,{}),(0,n.jsx)(e,{})]}))}((function(){const[e,t]=(0,o.useState)([]),[r,s]=(0,o.useState)(!1),[a,l]=(0,o.useState)(Ce),[u,h]=(0,o.useState)("observed"),[g,w]=(0,o.useState)(null),[_,y]=(0,o.useState)((()=>"1"!==new URLSearchParams(location.search).get("welcome")&&"1"===localStorage.getItem("history_banner_dismissed"))),[S,j]=(0,o.useState)(!0),[C,T]=(0,o.useState)([]),[L,$]=(0,o.useState)(!1),A=(0,o.useRef)(null),O=(0,o.useCallback)((()=>{chrome.storage.local.get([b,"last_logged_in_user"],(e=>{chrome.storage.sync.get(["last_check"],(t=>{j(!!e?.[b]?.ok||!e?.last_logged_in_user&&null!=t?.last_check)}))}))}),[]),E=(0,o.useCallback)((()=>{var e;chrome.storage.local.get(["last_logged_in_user"],(e=>{w(e?.last_logged_in_user||null)})),O(),e=e=>{chrome.storage.local.get(void 0,(r=>{const n=[];Object.keys(e).forEach((t=>{e[t].forEach((e=>{const r=new c({object:e});r.user=t,n.push(r)}))}));const o=n.map((e=>function(e,t){const r=e.getID(),n=e.getObservedUTC()||0,o=e.getChangeType()||"",s=e.getSeenCount(),a=e.user||"",l=a!==v,c=l?a:"other",u=x(c,l,r,t),h=i(r)?"comment":"post";let g="",p="",b="",m="n/a",k="",w=0;if(u&&"string"!=typeof u){const e=u;w=e.getCreatedUTC()||0,g=(e.getText()||"").trim(),p=(e.getBody?.()||"").trim(),b=e.getSubreddit?.()||"",w&&(m=d(n-w)||"n/a",k=new Date(1e3*w).toString())}g||p||(g=r||"");const _=u&&"string"!=typeof u?u.getPostID?.():void 0;let y="#",S=!1;return i(r)?_?y=Y(r,_):S=!0:y=Y(r),{id:r,action:o,actionVariant:ue(o),observedUTC:n,createdUTC:w,formattedObserved:f(n),formattedObservedFull:new Date(1e3*n).toString(),timeLength:m,formattedCreated:k,contentType:h,user:c,subreddit:b,text:g,body:p,href:y,needsResolve:S,seenCount:s}}(e,r)));t(o),s(!0)}))},chrome.storage.sync.get("user_subscriptions",(t=>{const r=p("changes","other",!1),n=[r],o={[r]:v};Object.keys(t.user_subscriptions).forEach((e=>{const t=p("changes",e,!0);n.push(t),o[t]=e})),chrome.storage.sync.get(n,(t=>{const r={};n.forEach((e=>{e in t&&t[e].length&&(r[o[e]]=t[e])})),e(r)}))}))}),[O]);(0,o.useEffect)((()=>{E(),m(k,[]).then(T);let e=null;const t=()=>{e&&clearTimeout(e),e=setTimeout(E,500)},r=(e,r)=>{const n=Object.keys(e);("sync"===r&&n.some((e=>e.startsWith("changes_")))||"local"===r&&n.some((e=>e.startsWith("items_"))))&&t(),("sync"===r&&e.last_check||"local"===r&&e[b])&&O(),"local"===r&&e.notification_log&&T(e.notification_log.newValue||[])};return chrome.storage.onChanged.addListener(r),()=>{chrome.storage.onChanged.removeListener(r),e&&clearTimeout(e)}}),[E]);const M=e=>{const t=`https://www.reddit.com/api/info.json?id=${encodeURIComponent(e)}`,r=`https://www.reddit.com/api/info?id=${encodeURIComponent(e)}`;(async()=>!!await oe())().then((e=>{if(e)throw new Error("a second account is signing in");return fetch(t,{credentials:"include"})})).then((e=>e.json())).then((t=>{const n=t?.data?.children&&Array.isArray(t.data.children)?t.data.children:[],o=n[0]?.data||(n.find((t=>t?.data?.name===e))||{}).data;if(o?.permalink)return void window.open(`https://www.reddit.com${o.permalink}?context=3`,"_blank");const s=o&&(o.link_id||("t3_"===o.parent_id?.substr(0,3)?o.parent_id:null));"t3_"===s?.substr(0,3)?window.open(Y(e,s),"_blank"):window.open(r,"_blank")})).catch((()=>{window.open(r,"_blank")}))},I=(0,o.useMemo)((()=>{const t=e.filter((e=>((e,t)=>0===t.length||t.includes(e.actionVariant))(e,a))),r=[...t];return"observed"===u?r.sort(((e,t)=>t.observedUTC-e.observedUTC)):"created"===u?r.sort(((e,t)=>t.createdUTC-e.createdUTC)):r.sort(((e,t)=>t.observedUTC-t.createdUTC-(e.observedUTC-e.createdUTC))),r}),[e,a,u]),D=!_,R=_&&0===e.length&&r;return r?(0,n.jsxs)(W,{children:[D?(0,n.jsx)(pe,{currentUser:g,onDismiss:()=>{localStorage.setItem("history_banner_dismissed","1"),y(!0)}}):(0,n.jsx)(Oe,{onClick:()=>{localStorage.removeItem("history_banner_dismissed"),y(!1)},children:"show welcome message"}),(0,n.jsxs)(De,{children:[(0,n.jsx)("h1",{style:{margin:0},children:"History"}),(0,n.jsx)(Re,{onClick:()=>{$(!0),setTimeout((()=>A.current?.scrollIntoView({behavior:"smooth"})),50)},children:"notification log"})]}),(0,n.jsx)(Te,{children:(0,n.jsxs)(Le,{children:[(0,n.jsxs)($e,{children:[(0,n.jsx)(Ae,{children:"filter"}),[["removed","mod removed"],["deleted","user deleted"],["locked","locked"],["unlocked","unlocked"],["approved","approved"],["edited","edited"]].map((([e,t])=>(0,n.jsxs)("label",{children:[(0,n.jsx)("input",{type:"checkbox",checked:a.includes(e),onChange:t=>{l(t.target.checked?[...a,e]:a.filter((t=>t!==e)))}}),t]},e)))]}),(0,n.jsxs)($e,{children:[(0,n.jsx)(Ae,{children:"sort"}),[["observed","observed"],["created","created"],["delta","time to action"]].map((([e,t])=>(0,n.jsxs)("label",{children:[(0,n.jsx)("input",{type:"radio",name:"sort",value:e,checked:u===e,onChange:()=>h(e)}),t]},e)))]}),(0,n.jsx)(Ee,{disabled:0===a.length&&"observed"===u,onClick:()=>{l([]),h("observed")},children:"reset"})]})}),I.length>0?I.map(((e,t)=>(0,n.jsx)(de,{row:e,onResolve:M},`${e.id}-${t}`))):(0,n.jsxs)(n.Fragment,{children:[R&&(0,n.jsx)(be,{currentUser:g}),!R&&0===e.length&&!S&&(0,n.jsxs)(Me,{children:[(0,n.jsx)(Ie,{}),"Scanning your recent posts and comments…"]}),!R&&(S||e.length>0)&&(0,n.jsx)(Me,{children:0===e.length?"No actions observed since extension installation.":"No events match the current filter."})]}),(0,n.jsx)(ye,{sectionRef:A,open:L,onToggle:()=>$(!L),entries:C})]}):null}))}},o={};function s(e){var t=o[e];if(void 0!==t)return t.exports;var r=o[e]={exports:{}};return n[e].call(r.exports,r,r.exports,s),r.exports}s.m=n,e=[],s.O=(t,r,n,o)=>{if(!r){var a=1/0;for(u=0;u<e.length;u++){for(var[r,n,o]=e[u],l=!0,i=0;i<r.length;i++)(!1&o||a>=o)&&Object.keys(s.O).every((e=>s.O[e](r[i])))?r.splice(i--,1):(l=!1,o<a&&(a=o));if(l){e.splice(u--,1);var c=n();void 0!==c&&(t=c)}}return t}o=o||0;for(var u=e.length;u>0&&e[u-1][2]>o;u--)e[u]=e[u-1];e[u]=[r,n,o]},s.n=e=>{var t=e&&e.__esModule?()=>e.default:()=>e;return s.d(t,{a:t}),t},r=Object.getPrototypeOf?e=>Object.getPrototypeOf(e):e=>e.__proto__,s.t=function(e,n){if(1&n&&(e=this(e)),8&n)return e;if("object"==typeof e&&e){if(4&n&&e.__esModule)return e;if(16&n&&"function"==typeof e.then)return e}var o=Object.create(null);s.r(o);var a={};t=t||[null,r({}),r([]),r(r)];for(var l=2&n&&e;"object"==typeof l&&!~t.indexOf(l);l=r(l))Object.getOwnPropertyNames(l).forEach((t=>a[t]=()=>e[t]));return a.default=()=>e,s.d(o,a),o},s.d=(e,t)=>{for(var r in t)s.o(t,r)&&!s.o(e,r)&&Object.defineProperty(e,r,{enumerable:!0,get:t[r]})},s.o=(e,t)=>Object.prototype.hasOwnProperty.call(e,t),s.r=e=>{"undefined"!=typeof Symbol&&Symbol.toStringTag&&Object.defineProperty(e,Symbol.toStringTag,{value:"Module"}),Object.defineProperty(e,"__esModule",{value:!0})},(()=>{var e={908:0};s.O.j=t=>0===e[t];var t=(t,r)=>{var n,o,[a,l,i]=r,c=0;if(a.some((t=>0!==e[t]))){for(n in l)s.o(l,n)&&(s.m[n]=l[n]);if(i)var u=i(s)}for(t&&t(r);c<a.length;c++)o=a[c],s.o(e,o)&&e[o]&&e[o][0](),e[o]=0;return s.O(u)},r=self.webpackChunkreveddit_real_time=self.webpackChunkreveddit_real_time||[];r.forEach(t.bind(null,0)),r.push=t.bind(null,r.push.bind(r))})();var a=s.O(void 0,[736],(()=>s(606)));a=s.O(a)})();