// Synced from the shared source (see shared.json): change it there, not here.
//
// The pictures in the stores' listings: the files shared.json names for them
// (listingPictures), and whether a picture a store shows is one of those. The stores
// write a picture anew, so its pixels are compared, not its bytes. Nothing beyond node:
// this reads PNG itself.
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { PICTURES } from './settings.mjs'

const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex')
// How many numbers make a pixel, by the PNG's color type: gray, RGB, a place in the
// palette, gray and alpha, RGBA
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const digest = (algorithm, bytes) => crypto.createHash(algorithm).update(bytes).digest('hex')

// A PNG's size and kind, from its header. Throws, with what's wrong as "it ...", for
// one this can't read.
function readHeader(bytes) {
    if (!SIGNATURE.equals(bytes.subarray(0, 8))) throw new Error("isn't a PNG")
    const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    const [depth, color, , , interlaced] = bytes.subarray(24)
    if (interlaced) throw new Error("is an interlaced PNG, which this can't read")
    return { width, height, depth, color }
}

// What each of PNG's five filters foretells of a byte, from those to its left, above it
// and above that one. A row holds what's left once that's taken away.
const FORETELL = [
    () => 0,
    left => left,
    (left, above) => above,
    (left, above) => (left + above) >> 1,
    (left, above, corner) => {
        const toLeft = Math.abs(above - corner)
        const toAbove = Math.abs(left - corner)
        const toCorner = Math.abs(left + above - 2 * corner)
        return toLeft <= toAbove && toLeft <= toCorner ? left : toAbove <= toCorner ? above : corner
    },
]

// A hash of a PNG's size and pixels, the same however it was written: as RGBA with 8
// bits each, and nothing where it's wholly see-through
export function pixelsOf(bytes) {
    const { width, height, depth, color } = readHeader(bytes)
    const chunks = { IDAT: [] }
    for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
        const type = bytes.toString('latin1', at + 4, at + 8)
        ;(chunks[type] ||= []).push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)))
    }
    const data = zlib.inflateSync(Buffer.concat(chunks.IDAT))
    const [palette, alphas] = [chunks.PLTE?.[0], chunks.tRNS?.[0]]
    const channels = CHANNELS[color]
    const rowLength = Math.ceil((width * channels * depth) / 8)
    const step = Math.max(1, (channels * depth) >> 3)
    const rgba = Buffer.alloc(width * height * 4)
    let above = Buffer.alloc(rowLength)
    for (let y = 0, to = 0; y < height; y++) {
        const start = y * (rowLength + 1)
        const foretell = FORETELL[data[start]]
        const row = data.subarray(start + 1, start + 1 + rowLength)
        for (let i = 0; i < rowLength; i++) row[i] += i < step ? foretell(0, above[i], 0) : foretell(row[i - step], above[i], above[i - step])
        // The nth number in the row, whole for a palette's and as 0 to 255 for the rest
        const most = 2 ** Math.min(depth, 8) - 1
        const number = n => {
            if (depth >= 8) return row[(n * depth) >> 3] // of 16 bits, the upper 8
            const bits = (row[(n * depth) >> 3] >> (8 - depth - ((n * depth) & 7))) & most
            return color === 3 ? bits : (bits * 255) / most
        }
        for (let x = 0; x < width; x++, to += 4) {
            const n = x * channels
            const first = number(n)
            const alpha = color === 3 ? (alphas?.[first] ?? 255) : channels % 2 ? 255 : number(n + channels - 1)
            if (!alpha) continue
            for (let i = 0; i < 3; i++) rgba[to + i] = color === 3 ? palette[first * 3 + i] : channels < 3 ? first : number(n + i)
            rgba[to + 3] = alpha
        }
        above = row
    }
    return `${width}×${height} ${digest('sha256', rgba)}`
}

// The same for a picture at an address, and nothing for one this can't read: a JPEG put in
// by hand is none of the files. Google's picture host sends a smaller one unless it's
// asked for the original (=s0).
export async function pixelsAt(url) {
    const res = await fetch(url.replace(/^(https:\/\/lh\d+\.googleusercontent\.com\/[^=]+)(=.*)?$/, '$1=s0'))
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    try {
        return pixelsOf(bytes)
    } catch {
        return undefined
    }
}

// What's wrong with the files shared.json names, as sentences
export function pictureProblems(named, root) {
    return Object.entries(named).flatMap(([kind, files]) =>
        [files].flat().flatMap(file => {
            const { name, takes, fits } = PICTURES[kind]
            const about = `${file}, the listing's ${name},`
            if (!fs.existsSync(path.join(root, file))) return [`${about} isn't there.`]
            try {
                const { width, height } = readHeader(fs.readFileSync(path.join(root, file)))
                return fits(width, height) ? [] : [`${about} is ${width}×${height} pixels, and the stores take ${takes}.`]
            } catch (error) {
                return [`${about} ${error.message}.`]
            }
        }),
    )
}

// The pictures `store` shows that shared.json names: [{ kind, name, files }], each file as
// { file, bytes, md5, pixels }
export function picturesFor(store, named, root) {
    return Object.entries(PICTURES)
        .filter(([kind, { stores }]) => named[kind] && stores.includes(store))
        .map(([kind, { name }]) => ({
            kind,
            name,
            files: [named[kind]].flat().map(file => {
                const bytes = fs.readFileSync(path.join(root, file))
                return { file, bytes, md5: digest('md5', bytes), pixels: pixelsOf(bytes) }
            }),
        }))
}

// How many of the pictures a store shows are the files', from the first on.
// `isSame(shown, file)` compares two of them.
export async function countRight(shown, files, isSame) {
    let right = 0
    while (right < Math.min(shown.length, files.length) && (await isSame(shown[right], files[right]))) right++
    return right
}

// The name a file is uploaded to a dashboard under: its own, with a hash of it, as the
// name is all Edge's shows of a picture ("logo-300.3f2a9c1b.png")
export const uploadName = ({ file, md5 }) => `${path.basename(file, path.extname(file))}.${md5.slice(0, 8)}.png`

let folder
// A copy of the file by that name, gone once the script ends
export function uploadCopy(picture) {
    if (!folder) {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'listing-pictures-'))
        process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }))
    }
    const copy = path.join(folder, uploadName(picture))
    fs.writeFileSync(copy, picture.bytes)
    return copy
}
