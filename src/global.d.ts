// Webpack DefinePlugin global
declare const __BUILT_FOR__: 'chrome' | 'firefox' | 'edge'
// The store this build is for. Unlike __BUILT_FOR__, which is 'chrome' in the
// Edge build too, this tells the two apart.
declare const __STORE__: 'chrome' | 'edge' | 'firefox'
declare const __DEV__: boolean
// Dev and staging builds: the local website (localhost:8080) may use the bridge
declare const __LOCAL_SITE__: boolean
// STORE_DESCRIPTION.txt's version history (release-history.js), newest first
declare const __RELEASE_HISTORY__: { version: string; date: string; notes: string[] }[]

// linkedom
declare module 'linkedom/worker' {
    export class DOMParser {
        parseFromString(string: string, type: string): Document
    }
}

// turndown
declare module 'turndown' {
    export default class TurndownService {
        turndown(html: string | Document): string
        addRule(
            key: string,
            rule: { filter: string; replacement: (content: string, node: Node, options: any) => string },
        ): void
    }
}
