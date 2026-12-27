// While the personal archive is off, as it is until a person turns it on,
// every thread offers it in a note above its comments, where the archive's own
// note goes (archive-missing.ts), so nothing of Reddit's opens or moves (the
// user, 12-03; every thread, not only one showing a moderator's removal,
// 12-27). It offers it until it's turned on, or until the note is closed by its
// ×, for good. The background says whether to offer it (archive-background.ts
// threadInvites), and only to this browser's own windows. The note renders in a
// closed shadow root, as the archive's do, and opens with the extension's name,
// its question set apart from the details.
import { threadCommentsSelector } from './comment-dom'
import { element, observe } from './dom-helpers'
import { fromLine, FROM_STYLES } from './archive-fill'
import { ARCHIVE_INVITE } from './archive-messages'
import { message, OLD_REDDIT_THREAD_NOTE } from './archive-missing'

export const INVITE = 'rev-archive-invite'

const STYLES = `
:host { display: block; margin: 8px 0; }
.note {
    position: relative;
    border-left: 3px solid #0079d3;
    background: rgba(0, 121, 211, 0.07);
    border-radius: 4px;
    padding: 6px 32px 6px 10px;
    font-size: 13px;
    line-height: 1.45;
}
p { margin: 0; }
${FROM_STYLES}
.status { font-size: 14px; font-weight: 700; }
.actions { margin-top: 8px; }
.turn-on {
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    color: #fff;
    background: #0079d3;
    border: 0;
    border-radius: 999px;
    padding: 3px 14px;
    cursor: pointer;
}
.turn-on:disabled { opacity: 0.6; cursor: default; }
.close {
    position: absolute;
    top: 4px;
    right: 6px;
    font: inherit;
    font-size: 18px;
    line-height: 1;
    color: inherit;
    opacity: 0.6;
    background: none;
    border: 0;
    padding: 2px 6px;
    cursor: pointer;
}
.close:hover { opacity: 1; }
`

// What the note says: its question, then once its person turns it on here, that it's on
const ASKING = [
    'Keep a copy of the posts and comments you read?',
    'When moderators or Reddit remove a post or comment after you read it, your copy can show in its place, ' +
        'marked as yours. Copies are kept only in this browser.',
]
const TURNED_ON = [
    'Copies of the posts and comments you read are on',
    'From now on, when moderators or Reddit remove a post or comment you read, your copy shows in its place. You ' +
        "can clear the copies or turn this off in the extension's options.",
]
const NOT_TURNED_ON = "It didn't turn on. Try again, or turn it on in the extension's options."

// A click a person made: a page's script can make one, but not a trusted one
const byPerson = (event: Event) => {
    event.preventDefault()
    return event.isTrusted
}

export class ThreadInvite {
    readonly path = window.location.pathname
    // Set by its person's click on "Turn it on", before the background has
    // answered: the archive's start that follows keeps this note, which then
    // says it's on
    turnedOnHere = false
    private failed = false
    private stopped = false
    private host?: HTMLElement
    private root?: ShadowRoot
    private watch: MutationObserver

    constructor(private isNewReddit: boolean) {
        // The thread's comments came, or Reddit drew them anew without the note
        this.watch = observe(document, threadCommentsSelector(isNewReddit), () => this.place())
        this.place()
    }

    // Also as the thread's page arrives again (archive-page.ts). Only on its
    // own thread's page: Reddit moves to the next page's address before its
    // comments arrive.
    place() {
        if (this.stopped || this.host?.isConnected || window.location.pathname !== this.path) return
        const at = document.querySelector(threadCommentsSelector(this.isNewReddit))
        if (!at) return
        if (!this.host) {
            this.host = element('div', INVITE)
            this.root = this.host.attachShadow({ mode: 'closed' })
            this.render()
        }
        at.before(this.host)
    }

    private render() {
        if (!this.root) return
        const style = document.createElement('style')
        style.textContent = STYLES + (this.isNewReddit ? '' : OLD_REDDIT_THREAD_NOTE)
        const close = element('button', 'close', '×')
        close.setAttribute('aria-label', 'Close')
        close.title = this.turnedOnHere ? 'Close' : "Close, and don't offer this again"
        close.addEventListener('click', event => {
            if (byPerson(event)) this.close()
        })
        const [status, detail] = this.turnedOnHere ? TURNED_ON : ASKING
        const lines: HTMLElement[] = [fromLine(), element('p', 'status', status), element('p', 'detail', detail)]
        if (!this.turnedOnHere) {
            const turnOn = element('button', 'turn-on', 'Turn it on') as HTMLButtonElement
            turnOn.addEventListener('click', event => {
                if (byPerson(event)) this.turnOn(turnOn)
            })
            lines.push(element('p', 'actions', turnOn))
            if (this.failed) lines.push(element('p', 'failed', NOT_TURNED_ON))
        }
        this.root.replaceChildren(style, element('div', 'note', close, ...lines))
    }

    private turnOn(button: HTMLButtonElement) {
        button.disabled = true
        this.turnedOnHere = true
        message({ action: ARCHIVE_INVITE, answer: 'on' }).then(answer => {
            if (this.stopped) return
            this.turnedOnHere = !!answer?.ok
            this.failed = !answer?.ok
            this.render()
        })
    }

    // Closed by its person: no thread offers it again, unless it's on already
    private close() {
        if (!this.turnedOnHere) message({ action: ARCHIVE_INVITE, answer: 'no' })
        this.stop()
    }

    stop() {
        this.stopped = true
        this.watch.disconnect()
        this.host?.remove()
    }
}
