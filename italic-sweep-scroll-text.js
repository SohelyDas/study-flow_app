/**
 * Italic Sweep Scroll Text (Vanilla JavaScript)
 *
 * A pinned statement that writes itself as you scroll or auto-plays.
 * Syntax:
 *  - *emphasis* leans into italic
 *  - [] is an inline mark
 *  - \n forces a line
 */
(function (global) {
  const DEFAULT_TEXT = "A page [] only *comes alive* when someone takes the time to [] scroll it."
  const DEFAULT_RANGE = [0.03, 0.44, 0.6, 0.95]
  const FONT = "'Newsreader', 'Iowan Old Style', 'Palatino Linotype', Georgia, serif"

  const IST_LETTER = 0.93
  const IST_LETTER_WAIT = 2
  const IST_GLYPH_WAIT = 5.75
  const IST_GLYPH_OPEN = 2
  const IST_GLYPH_CLOSE = 1
  const IST_GIVE = 1
  const IST_GLYPH_CLOSE_GAP = 2.5
  const IST_EXIT_STEP = 0.8
  const IST_EXIT_WORD = 1.6
  const IST_LAG = 0.5
  const IST_LAG_MAX = 4
  const IST_GAP = 0.07
  const IST_POSES = [
    [0.68, 0.34, 0.26, 0.05],
    [0.68, 0.05, 0.68, 0.34],
    [0.26, 0.05, 0.68, 0.05],
    [0.68, 0.34, 0.68, 0.34],
  ]
  const IST_POSE_SECONDS = 0.42

  function istClamp(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v
  }
  function istInOutExpo(u) {
    if (u <= 0) return 0
    if (u >= 1) return 1
    return u < 0.5 ? Math.pow(2, 20 * u - 10) / 2 : (2 - Math.pow(2, 10 - 20 * u)) / 2
  }
  function istOutCubic(u) {
    const k = 1 - istClamp(u)
    return 1 - k * k * k
  }
  function istInOutCubic(u) {
    const c = istClamp(u)
    return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(2 - 2 * c, 3) / 2
  }

  function istParse(text) {
    const out = []
    let em = false
    let cur = ""
    let a = -1
    let b = -1
    const flush = () => {
      if (cur === "[]") out.push({ kind: "glyph", text: "", a: 0, b: 0 })
      else if (cur) out.push({ kind: "word", text: cur, a: a < 0 ? 0 : a, b: a < 0 ? 0 : b })
      cur = ""
      a = -1
      b = -1
    }
    for (const ch of text) {
      if (ch === "*") {
        em = !em
        continue
      }
      if (ch === "\n") {
        flush()
        out.push({ kind: "break", text: "", a: 0, b: 0 })
        continue
      }
      if (ch === " " || ch === "\t" || ch === "\r") {
        flush()
        continue
      }
      if (em) {
        if (a < 0) a = cur.length
        b = cur.length + ch.length
      }
      cur += ch
    }
    flush()
    return out
  }

  function istPlan(tokens, overlap) {
    const words = []
    const letters = []
    const glyphs = []
    let cursor = -1000
    let end = 0
    for (const t of tokens) {
      if (t.kind === "word") {
        const s = words.length
        words.push({ s, d: overlap })
        end = Math.max(end, s + overlap)
        const ls = []
        for (let k = t.a; k < t.b; k++) {
          cursor = Math.max(cursor + IST_LETTER, s + IST_LETTER_WAIT)
          ls.push(cursor)
          end = Math.max(end, cursor)
        }
        letters.push(ls)
      } else if (t.kind === "glyph") {
        const s = words.length ? words.length - 1 + IST_GLYPH_WAIT : 0
        glyphs.push({ s, d: IST_GLYPH_OPEN })
        end = Math.max(end, s + 0.25 + IST_GLYPH_OPEN)
      }
    }
    const exitGlyphs = glyphs.map((_, g) => ({ s: g * IST_GLYPH_CLOSE_GAP, d: IST_GLYPH_CLOSE }))
    const base = glyphs.length ? glyphs.length * IST_GLYPH_CLOSE_GAP + 0.5 : 0
    const exitWords = words.map((_, i) => ({ s: base + i * IST_EXIT_STEP, d: IST_EXIT_WORD }))
    const exitLen = base + Math.max(0, words.length - 1) * IST_EXIT_STEP + IST_EXIT_WORD
    return { words, letters, glyphs, enterLen: end, exitWords, exitGlyphs, exitLen }
  }

  function istTimes(plan, p, range, exit) {
    const te = plan.enterLen * istClamp((p - range[0]) / Math.max(1e-6, range[1] - range[0]))
    const tx = exit ? plan.exitLen * istClamp((p - range[2]) / Math.max(1e-6, range[3] - range[2])) : 0
    return [te, tx]
  }

  function istWord(plan, i, te, tx, rise, lift) {
    const w = plan.words[i]
    const u = istClamp((te - w.s) / w.d)
    const x = plan.exitWords[i]
    const v = istClamp((tx - x.s) / x.d)
    const y = rise * (1 - istInOutExpo(u)) - lift * istOutCubic(v)
    const o = istClamp(u / 0.03) * (1 - istClamp((v - 0.92) / 0.08))
    return [y, o]
  }

  function istGap(plan, g, te, tx, d) {
    const k = Math.min(IST_LAG_MAX, Math.max(0, d))
    const a = plan.glyphs[g]
    const b = plan.exitGlyphs[g]
    return istInOutCubic((te - a.s + k * IST_LAG) / IST_GIVE) * (1 - istInOutCubic((tx - b.s - 0.5 - k * IST_LAG) / IST_GIVE))
  }

  function istOpen(plan, g, te, tx) {
    const a = plan.glyphs[g]
    const b = plan.exitGlyphs[g]
    return istInOutExpo((te - a.s - 0.25) / a.d) * (1 - istInOutCubic((tx - b.s) / b.d))
  }

  function istItalic(plan, i, te) {
    const ls = plan.letters[i]
    let n = 0
    while (n < ls.length && te >= ls[n]) n++
    return n
  }

  function istGlyphPose(seconds, g) {
    const at = Math.max(0, seconds) / IST_POSE_SECONDS + g * 1.5
    const i = Math.floor(at)
    const k = istInOutCubic((at - i - 0.6) / 0.4)
    const from = IST_POSES[i % IST_POSES.length]
    const to = IST_POSES[(i + 1) % IST_POSES.length]
    return from.map((v, n) => v + (to[n] - v) * k)
  }

  function istGlyphMax() {
    return Math.max(...IST_POSES.map((p) => p[0] + p[2])) + IST_GAP
  }

  class ItalicSweepScrollText {
    constructor(target, options = {}) {
      this.target = typeof target === "string" ? document.querySelector(target) : target
      if (!this.target) throw new Error("Target element not found")

      this.text = options.text || DEFAULT_TEXT
      this.height = options.height || "100svh"
      this.scrollLength = options.scrollLength || "340svh"
      this.range = options.range || DEFAULT_RANGE
      this.lead = options.lead ?? 0.25
      this.rise = options.rise ?? 0.59
      this.lift = options.lift ?? 0.27
      this.overlap = options.overlap ?? 3.5
      this.smoothing = options.smoothing ?? 0.14
      this.exit = options.exit ?? true
      this.sweep = options.sweep ?? true
      this.glyphLoop = options.glyphLoop ?? true
      this.autoPlay = options.autoPlay ?? false
      this.align = options.align || "center"
      this.fontFamily = options.fontFamily || FONT
      this.className = options.className || ""

      this.tokens = istParse(this.text)
      this.plan = istPlan(this.tokens, Math.max(0.5, this.overlap))
      this.rows = null
      this.alive = true

      this.live = {
        words: [],
        ital: [],
        rest: [],
        slots: [],
        links: [],
        tf: [],
        op: [],
        it: [],
        gl: [],
        sp: 0,
        eased: -1,
        paint: () => {},
      }

      this.initDOM()
      this.bindEvents()
    }

    initDOM() {
      const isAuto = Boolean(this.autoPlay && this.autoPlay > 0)
      this.root = document.createElement("div")
      this.root.className = "ist-root" + (this.className ? " " + this.className : "")
      this.root.setAttribute("data-flow", "")
      this.root.style.height = isAuto ? this.height : this.scrollLength

      this.stage = document.createElement("div")
      this.stage.className = "ist-stage"
      this.stage.style.height = this.height

      this.p = document.createElement("p")
      this.p.className = "ist-p"
      this.p.setAttribute("data-align", this.align)
      this.p.style.fontFamily = this.fontFamily

      // Screen reader announcement
      const spoken = document.createElement("span")
      spoken.className = "ist-sr"
      let spokenHTML = ""
      this.tokens.forEach((t) => {
        if (t.kind !== "word") return
        if (t.b > t.a) {
          spokenHTML += `${t.text.slice(0, t.a)}<em>${t.text.slice(t.a, t.b)}</em>${t.text.slice(t.b)} `
        } else {
          spokenHTML += `${t.text} `
        }
      })
      spoken.innerHTML = spokenHTML

      // Visual rendering container
      this.visual = document.createElement("span")
      this.visual.setAttribute("aria-hidden", "true")

      this.spRef = document.createElement("span")
      this.spRef.className = "ist-sp"
      this.spRef.innerHTML = "&nbsp;"
      this.visual.appendChild(this.spRef)

      this.linesContainer = document.createElement("span")
      this.linesContainer.className = "ist-lines-wrap"
      this.visual.appendChild(this.linesContainer)

      this.p.appendChild(spoken)
      this.p.appendChild(this.visual)
      this.stage.appendChild(this.p)
      this.root.appendChild(this.stage)
      this.target.appendChild(this.root)

      this.renderLines([this.tokens.map((_, i) => i)])
    }

    renderLines(rows) {
      this.linesContainer.innerHTML = ""
      rows.forEach((row) => {
        const line = document.createElement("span")
        line.className = "ist-line"
        row.forEach((tokenIndex) => {
          const t = this.tokens[tokenIndex]
          if (t.kind === "break") {
            const br = document.createElement("br")
            br.className = "ist-br"
            line.appendChild(br)
            return
          }
          if (t.kind === "glyph") {
            const wrap = document.createElement("span")
            wrap.className = "ist-t"
            const slot = document.createElement("span")
            slot.className = "ist-slot"
            slot.setAttribute("data-g", "")
            const pc1 = document.createElement("span")
            pc1.className = "ist-pc"
            const pc2 = document.createElement("span")
            pc2.className = "ist-pc"
            slot.appendChild(pc1)
            slot.appendChild(pc2)
            wrap.appendChild(slot)
            line.appendChild(wrap)
            return
          }
          const wordWrap = document.createElement("span")
          wordWrap.className = "ist-t"
          wordWrap.setAttribute("data-w", "")

          if (t.b > t.a) {
            if (t.a > 0) {
              wordWrap.appendChild(document.createTextNode(t.text.slice(0, t.a)))
            }
            const ital = document.createElement("span")
            ital.className = "ist-i"
            ital.textContent = this.sweep ? "" : t.text.slice(t.a, t.b)
            wordWrap.appendChild(ital)

            const rest = document.createElement("span")
            rest.className = "ist-r"
            rest.textContent = this.sweep ? t.text.slice(t.a, t.b) : ""
            wordWrap.appendChild(rest)

            if (t.b < t.text.length) {
              wordWrap.appendChild(document.createTextNode(t.text.slice(t.b)))
            }
          } else {
            wordWrap.appendChild(document.createTextNode(t.text))
          }
          line.appendChild(wordWrap)
          line.appendChild(document.createTextNode(" "))
        })
        this.linesContainer.appendChild(line)
      })

      this.refreshNodeCache()
    }

    refreshNodeCache() {
      const L = this.live
      L.words = Array.from(this.p.querySelectorAll("[data-w]"))
      L.ital = L.words.map((w) => w.querySelector(".ist-i"))
      L.rest = L.words.map((w) => w.querySelector(".ist-r"))
      L.slots = Array.from(this.p.querySelectorAll("[data-g]"))
      L.tf = []
      L.op = []
      L.it = []
      L.gl = []

      const wordIdx = []
      const glyphIdx = []
      let nw = 0
      let ng = 0
      this.tokens.forEach((t, n) => {
        if (t.kind === "word") wordIdx[n] = nw++
        else if (t.kind === "glyph") glyphIdx[n] = ng++
      })

      L.links = L.words.map(() => [])
      const before = this.align === "left" ? 0 : -0.5
      const after = this.align === "left" ? 1 : 0.5
      for (const row of this.rows || []) {
        const cells = row.filter((n) => this.tokens[n].kind !== "break")
        cells.forEach((n, at) => {
          if (this.tokens[n].kind !== "word") return
          cells.forEach((m, gat) => {
            if (this.tokens[m].kind !== "glyph") return
            L.links[wordIdx[n]].push([glyphIdx[m], at < gat ? before : after, Math.abs(at - gat) - 1])
          })
        })
      }
    }

    bindEvents() {
      const root = this.root
      const para = this.p
      const L = this.live
      const [r0, r1, r2, r3] = this.range
      const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
      const wordTokens = this.tokens.filter((t) => t.kind === "word")
      const widest = istGlyphMax()

      let te = 0
      let tx = 0
      let seconds = 0

      const paint = (mode) => {
        const final = mode > 0
        for (let i = 0; i < L.words.length; i++) {
          let x = 0
          let y = 0
          let o = 1
          if (!final) {
            const w = istWord(this.plan, i, te, tx, this.rise, this.lift)
            y = w[0]
            o = w[1]
            for (const link of L.links[i]) {
              const pose = istGlyphPose(seconds, link[0])
              x += link[1] * (pose[0] + pose[2] + IST_GAP + L.sp) * (istGap(this.plan, link[0], te, tx, link[2]) - istGap(this.plan, link[0], te, tx, 0))
            }
          }
          const tf = "translate(" + x.toFixed(4) + "em," + y.toFixed(4) + "em)"
          if (L.tf[i] !== tf) {
            L.tf[i] = tf
            L.words[i].style.transform = tf
          }
          const op = o.toFixed(3)
          if (L.op[i] !== op) {
            L.op[i] = op
            L.words[i].style.opacity = op
          }
          const tok = wordTokens[i]
          const ital = L.ital[i]
          const rest = L.rest[i]
          if (tok && ital && rest) {
            const n = final || !this.sweep ? tok.b - tok.a : istItalic(this.plan, i, te)
            if (L.it[i] !== n) {
              L.it[i] = n
              ital.textContent = tok.text.slice(tok.a, tok.a + n)
              rest.textContent = tok.text.slice(tok.a + n, tok.b)
            }
          }
        }

        for (let g = 0; g < L.slots.length; g++) {
          const open = final ? 1 : istOpen(this.plan, g, te, tx)
          const room = final ? 1 : istGap(this.plan, g, te, tx, 0)
          const pose = mode === 1 ? [widest - IST_GAP, 0.05, 0, 0] : istGlyphPose(mode ? 0 : seconds, g)
          const key = open.toFixed(4) + room.toFixed(4) + pose.map((v) => v.toFixed(4)).join()
          if (L.gl[g] === key) continue
          L.gl[g] = key
          const slot = L.slots[g]
          const one = slot.firstElementChild
          const two = slot.lastElementChild
          slot.style.gap = (IST_GAP * open).toFixed(4) + "em"
          slot.style.width = ((pose[0] + pose[2] + IST_GAP) * room).toFixed(4) + "em"
          slot.style.marginRight = (L.sp * room).toFixed(4) + "em"
          one.style.width = (pose[0] * open).toFixed(4) + "em"
          one.style.borderRadius = Math.min(pose[1], (pose[0] * open) / 2).toFixed(4) + "em"
          two.style.width = (pose[2] * open).toFixed(4) + "em"
          two.style.borderRadius = Math.min(pose[3], (pose[2] * open) / 2).toFixed(4) + "em"
        }
      }
      L.paint = paint

      const measure = () => {
        root.setAttribute("data-flow", "")
        L.tf = []
        L.op = []
        L.it = []
        L.gl = []
        const fs = parseFloat(getComputedStyle(para).fontSize) || 16
        L.sp = this.spRef ? this.spRef.getBoundingClientRect().width / fs : 0.25
        paint(1)

        const held = []
        L.words.forEach((w, i) => {
          const ital = L.ital[i]
          const rest = L.rest[i]
          const tok = wordTokens[i]
          if (!ital || !rest || !tok) return
          const leaning = w.getBoundingClientRect().width
          ital.textContent = ""
          rest.textContent = tok.text.slice(tok.a, tok.b)
          const upright = w.getBoundingClientRect().width
          w.style.minWidth = Math.max(leaning, upright) + "px"
          held.push(w)
        })

        const cells = Array.from(para.querySelectorAll(".ist-t"))
        const next = [[]]
        let top = -1e9
        let c = 0
        this.tokens.forEach((t, n) => {
          if (t.kind === "break") {
            next[next.length - 1].push(n)
            next.push([])
            top = -1e9
            return
          }
          const y = cells[c++].offsetTop
          if (top > -1e8 && Math.abs(y - top) > 2 && next[next.length - 1].length) next.push([])
          top = y
          next[next.length - 1].push(n)
        })
        for (const w of held) w.style.minWidth = ""
        const clean = next.filter((r) => r.length)

        const same = this.rows && this.rows.length === clean.length && this.rows.every((r, i) => r.join() === clean[i].join())
        if (!same) {
          this.rows = clean
          this.renderLines(clean)
        }
        root.removeAttribute("data-flow")
        L.tf = []
        L.op = []
        L.it = []
        L.gl = []
        paint(reduce ? 2 : 0)
      }

      measure()

      if (reduce) {
        paint(2)
        return
      }

      let raf = 0
      let last = 0
      let seen = true
      let width = root.offsetWidth

      const target = () => {
        const stage = this.stage
        const rect = root.getBoundingClientRect()
        const pinned = rect.height - (stage ? stage.offsetHeight : 0)
        if (pinned < 8) {
          const vh = window.innerHeight || 1
          return istClamp((vh - rect.top) / (vh + rect.height))
        }
        const extra = Math.max(0, this.lead) * (stage ? stage.offsetHeight : 0)
        return istClamp((extra - rect.top) / (pinned + 2 * extra))
      }

      const pass = this.autoPlay && this.autoPlay > 0 ? this.autoPlay : 0
      const PAUSE = 0.6
      let t0 = -1
      const autoGoal = (now) => {
        if (t0 < 0) t0 = now
        const s = ((now - t0) / 1000) % (pass + PAUSE)
        return istClamp(s / pass)
      }

      const frame = (now) => {
        if (!this.alive) return
        raf = seen ? requestAnimationFrame(frame) : 0
        const dt = last ? Math.min(0.1, (now - last) / 1000) : 0
        last = now
        const goal = pass ? autoGoal(now) : target()
        if (pass || L.eased < 0 || this.smoothing <= 0) L.eased = goal
        else {
          L.eased += (goal - L.eased) * (1 - Math.exp(-dt / this.smoothing))
          if (Math.abs(goal - L.eased) < 0.0002) L.eased = goal
        }
        const t = istTimes(this.plan, L.eased, [r0, r1, r2, r3], this.exit)
        te = t[0]
        tx = t[1]
        seconds = this.glyphLoop ? now / 1000 : 0
        paint(0)
      }

      frame(performance.now())

      this.io =
        typeof IntersectionObserver === "function"
          ? new IntersectionObserver((entries) => {
              seen = entries[entries.length - 1].isIntersecting
              if (seen && !raf && !reduce) {
                last = 0
                raf = requestAnimationFrame(frame)
              }
            })
          : null
      if (this.io) this.io.observe(root)

      this.ro =
        typeof ResizeObserver === "function"
          ? new ResizeObserver(() => {
              if (Math.abs(root.offsetWidth - width) < 1) return
              width = root.offsetWidth
              measure()
            })
          : null
      if (this.ro) this.ro.observe(root)

      const fonts = document.fonts
      const onFont = () => {
        if (this.alive) measure()
      }
      if (fonts && fonts.ready) fonts.ready.then(onFont)
      if (fonts && fonts.addEventListener) fonts.addEventListener("loadingdone", onFont)

      this.teardown = () => {
        this.alive = false
        cancelAnimationFrame(raf)
        if (this.io) this.io.disconnect()
        if (this.ro) this.ro.disconnect()
        if (fonts && fonts.removeEventListener) fonts.removeEventListener("loadingdone", onFont)
        if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root)
      }
    }

    destroy() {
      if (this.teardown) this.teardown()
    }
  }

  // Export globally
  global.ItalicSweepScrollText = ItalicSweepScrollText
})(typeof window !== "undefined" ? window : this)
