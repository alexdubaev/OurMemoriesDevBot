import type { PostcardData, Template } from './catalog'

// Original plates in a common 840 × 420 drawing space. No external images or network requests.
export function illustrate(c: CanvasRenderingContext2D, t: Template, data: PostcardData) {
  const { ink, accent, paper } = t
  const ivory = '#fff6df', red = '#e76548', gold = '#efb74f', sage = '#79a387'
  const pine = '#285a50', blue = '#4580a2', plum = '#613a57', rose = '#f1a294'
  c.lineCap = c.lineJoin = 'round'
  const path = (d: string, fill: string, stroke?: string, width = 4) => {
    const p = new Path2D(d)
    if (fill) { c.fillStyle = fill; c.fill(p) }
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p) }
  }
  const line = (d: string, color: string, width = 4) => path(d, '', color, width)
  const oval = (x: number, y: number, rx: number, ry: number, color: string, angle = 0) => {
    c.beginPath()
    c.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2)
    c.fillStyle = color
    c.fill()
  }
  const dot = (x: number, y: number, r: number, color: string) => oval(x, y, r, r, color)
  const box = (x: number, y: number, w: number, h: number, color: string) => {
    c.fillStyle = color
    c.fillRect(x, y, w, h)
  }
  const at = (x: number, y: number, mag: number, angle: number, draw: () => void) => {
    c.save()
    c.translate(x, y)
    c.rotate(angle)
    c.scale(mag, mag)
    draw()
    c.restore()
  }
  const star = (x: number, y: number, size: number, color: string) =>
    at(x, y, size / 22, 0, () => path('M0 -22 Q2 -2 17 0 Q2 2 0 22 Q-2 2 -17 0 Q-2 -2 0 -22', color))
  const number = (value: string, x: number, y: number, size: number, color: string) => {
    c.fillStyle = color
    c.font = '900 ' + size + 'px Nunito'
    c.textAlign = 'center'
    c.fillText(value, x, y)
  }
  const bloom = (x: number, y: number, r: number, color: string) => {
    for (let i = 0; i < 7; i++) {
      const a = i * Math.PI * 2 / 7
      oval(x + Math.cos(a) * r / 2, y + Math.sin(a) * r / 2, r * 0.53, r * 0.29, color, a)
    }
    dot(x, y, r * 0.29, gold)
    for (let i = 0; i < 7; i++) dot(x + Math.cos(i) * r / 6, y + Math.sin(i) * r / 6, 2, plum)
  }
  const sprig = (x: number, y: number, scale: number, angle: number, color = sage) => at(x, y, scale, angle, () => {
    line('M0 0 Q-15 -95 8 -190', pine, 3)
    for (let i = 0; i < 5; i++) {
      const dx = i * (i - 3)
      oval(dx - 23, -38 - i * 31, 32, 9, color, 0.75)
      oval(dx + 16, -50 - i * 31, 27, 8, i % 2 ? pine : color, -0.85)
    }
  })
  const pineTree = (x: number, y: number, scale: number, color = pine) => at(x, y, scale, 0, () => {
    box(-6, -45, 12, 45, '#845934')
    path('M0 -200 L-43 -124 L-21 -128 L-65 -70 L-37 -77 L-81 -20 L76 -20 L34 -78 L61 -69 L19 -129 L44 -120 Z', color)
    line('M0 -157 V-39 M-23 -106 L0 -87 L26 -109 M-35 -67 L0 -46 L33 -67', '#fff6df88', 4)
  })
  const house = (x: number, y: number, scale: number, color: string) => at(x, y, scale, 0, () => {
    box(-59, -108, 118, 108, color)
    box(28, -170, 18, 68, color)
    path('M-80 -98 L-6 -180 L80 -98 Z', ivory)
    box(-13, -62, 29, 62, pine)
    box(-47, -83, 22, 27, gold)
    box(24, -83, 22, 27, gold)
    dot(0, -124, 9, blue)
  })
  const mountains = (x: number, y: number, size = 1) => at(x, y, size, 0, () => {
    box(-155, -109, 310, 218, '#c2dfe1')
    dot(83, -51, 35, gold)
    path('M-155 50 L-64 -72 L52 69 L102 3 L155 59 V109 H-155Z', blue)
    path('M-96 -29 L-64 -72 L-21 -20 L-62 -37 L-73 -26Z', ivory)
    path('M-155 52 Q-80 120 31 44 Q90 12 155 56 V109 H-155Z', sage)
    pineTree(-90, 102, 0.49)
    pineTree(-57, 91, 0.32)
  })
  const bird = (x: number, y: number, angle: number, flip: number, color: string) => at(x, y, 1, angle, () => {
    c.scale(flip, 1)
    path('M-136 17 L-216 -57 L-102 -21 Q-80 -111 12 -51 Q99 -169 119 -26 Q80 100 -36 84 Q-104 78 -136 17', color)
    path('M118 -47 L153 -29 L112 -22', gold)
    dot(90, -54, 7, ink)
    path('M-105 -35 Q-81 85 23 9 Q-39 -58 -105 -35', ivory)
    line('M-48 83 L-48 109 M-21 79 L-21 109', ink, 5)
  })
  const ribbon = (x: number, y: number, scale: number) => at(x, y, scale, 0, () => {
    path('M0 0 C-199 26 -171 -154 -47 -62 L4 -9 C86 -151 188 -92 141 -29 Q117 1 0 0', red)
    line('M-20 -9 Q-126 -17 -119 -54 Q-116 -81 -20 -9 M20 -8 Q101 -85 115 -60 Q135 -24 20 -8', rose, 9)
    dot(0, -4, 22, '#ac3829')
  })
  const letter = (scale: number, angle: number) => at(420, 230, scale, angle, () => {
    path('M-239 -78 L0 -194 L239 -78 V144 H-239Z', '#cb895b')
    box(-195, -147, 390, 240, '#fffdf5')
    for (let n = 0; n < 3; n++) box(-150, -107 + n * 23, n === 2 ? 185 : 296, 5, '#d7bd99')
    path('M-239 -78 L0 43 L239 -78 V144 H-239Z', '#e7b781')
    path('M-239 144 L0 -7 L239 144Z', '#f4c996')
    dot(0, 29, 39, '#a5362b')
    bloom(0, 29, 24, red)
  })
  const cloud = (x: number, y: number, scale: number) => at(x, y, scale, 0, () => {
    path('M-65 0 C-110 0 -93 -53 -52 -41 C-57 -106 45 -122 50 -46 C104 -57 114 0 77 0 Z', ivory)
  })
  const streamers = () => {
    for (let i = 0; i < 38; i++) {
      const x = 33 + i * 157 % 773
      const y = 33 + i * 73 % 337
      at(x, y, 1, i * 2.4, () => box(-4, -11, 9, 24, [red, blue, sage, rose, gold][i % 5]))
    }
  }

  // Frames extend into otherwise unused margins. They never enter the text or QR columns.
  switch (t.id) {
    case 'birthday-1': {
      for (const flip of [1, -1]) at(flip > 0 ? 0 : 840, 0, 1, 0, () => {
        c.scale(flip, 1)
        path('M12 18 L200 28 Q180 185 92 243 L159 390 L12 390Z', '#e76d50')
        path('M12 18 L114 28 Q101 191 49 243 L98 390 L12 390Z', '#c74937')
        line('M25 29 Q74 199 53 239 L52 379 M146 32 Q151 172 72 236 L127 379', '#ff9774', 9)
        line('M14 237 L92 255', gold, 21)
        star(159, 209, 30, gold)
      })
      line('M44 21 Q420 109 796 21', pine, 4)
      for (let i = 0; i < 11; i++) {
        const a = (i - 5) / 5
        at(420 + 65 * (i - 5), 65 - 33 * a * a, 1, -a * 0.2, () =>
          path('M-28 0 H28 L0 45Z', [gold, sage, red, blue][i % 4]))
      }
      if (!data.photo) {
        box(263, 232, 314, 106, '#e4876b')
        box(298, 173, 244, 59, '#f3bd71')
        for (let i = 0; i < 8; i++) oval(283 + i * 39, 239, 20, 19, ivory)
        for (let i = 0; i < 5; i++) {
          const x = 330 + i * 45
          box(x, 132, 11, 45, i % 2 ? red : pine)
          oval(x + 5, 120, 7, 13, gold, 0.2)
          dot(x + 5, 296, 8, ivory)
        }
        box(226, 338, 388, 12, pine)
        path('M383 349 H457 L494 389 H346Z', sage)
      }
      break
    }
    case 'birthday-2': {
      streamers()
      const age = data.age?.match(/^\d{1,3}(?!\d)/)?.[0]
      if (age) {
        const size = age.length === 3 ? 360 : 420
        number(age, 430, 250, size, red)
        number(age, 415, 233, size, ink)
      } else {
        for (let i = 0; i < 3; i++) {
          line('M' + (255 + i * 165) + ' 219 Q360 300 422 386', ink, 4)
          oval(255 + i * 165, i === 1 ? 122 : 170, 90, 109, [red, blue, plum][i], (i - 1) * 0.32)
          oval(230 + i * 165, i === 1 ? 68 : 116, 10, 25, ivory, 0.42)
        }
      }
      break
    }
    case 'birthday-3':
      for (let i = 0; i < 17; i++) at(420, 305, 1, (i - 8) * 0.18, () => {
        path('M-18 -70 L-15 -255 L12 -275 L14 -72Z', i % 2 ? rose : gold)
      })
      at(420, 245, 1, -0.08, () => number('Ура!', 0, 0, 233, ivory))
      break
    case 'birthday-4':
      for (let i = 0; i < 13; i++) {
        const x = 51 + i * 61, y = 72 + (i * 73) % 161
        c.globalAlpha = 0.88
        sprig(x, 372, 0.88, Math.sin(i) * 0.45)
        line('M' + x + ' 378 Q' + (x + 29) + ' 205 ' + x + ' ' + y, pine)
        bloom(x, y, 41 + (i * 29 % 31), [red, rose, '#e2a147', '#bd718c'][i % 4])
      }
      break
    case 'birthday-5':
      for (let i = 0; i < 51; i++) star(26 + (i * 89 % 790), 24 + i * 111 % 362, 4 + i % 11, ivory)
      at(292, 217, 1.14, -0.25, () => {
        oval(0, 0, 247, 43, gold)
        dot(0, 0, 142, '#d97565')
        line('M-111 -85 Q-39 -51 117 -74 M-132 -29 Q-38 4 136 -24 M-104 88 Q-16 116 102 89', rose, 16)
        line('M-239 -6 C-244 48 244 48 239 -6', gold, 22)
      })
      at(659, 161, 1.13, 0.62, () => {
        path('M-36 37 L-80 103 L-20 78 L0 194 L20 78 L80 103 L36 37', red)
        path('M0 -129 Q68 -59 38 66 H-38 Q-68 -59 0 -129', ivory)
        dot(0, -26, 29, blue)
        dot(0, -26, 18, paper)
      })
      break
    case 'birthday-6':
      box(14, 14, 812, 392, '#111616')
      for (let n = 0; n < 22; n++) for (const y of [26, 371]) box(28 + n * 36, y, 19, 20, paper)
      for (let n = 0; n < 3; n++) {
        const x = 156 + n * 264
        box(x - 126, 62, 252, 294, [gold, rose, sage][n])
        if (!(data.photo && n === 1)) bloom(x, 210, 87, [red, ivory, gold][n])
      }
      break
    case 'birthday-7':
      path('M99 331 L234 69 H628 L747 331Z', ink)
      path('M115 315 L248 87 H614 L728 315Z', ivory)
      for (let i = 0; i < 13; i++) dot(176 + 41 * i, 342, 10, accent)
      for (const x of [154, 686]) {
        line('M' + x + ' 320 v-84', ink, 7)
        dot(x, 235, 13, gold)
      }
      at(422, 195, 1, -0.05, () => number('БИС!', 0, 18, 132, accent))
      star(120, 108, 74, accent)
      star(729, 112, 56, gold)
      break
    case 'birthday-8':
      path('M144 118 L233 65 L338 91 L424 29 L593 93 L676 81 L799 198 L730 288 L546 319 L374 392 L151 321 L20 220Z', '#b6cba3')
      path('M430 229 L509 132 L584 224Z', '#729e91')
      path('M482 165 L509 132 L537 167 L511 160 L498 170Z', ivory)
      line('M37 298 q18 12 36 0 t36 0 M629 339 q18 12 36 0 t36 0 t36 0', blue, 5)
      pineTree(204, 245, 0.64)
      pineTree(139, 229, 0.47)
      c.setLineDash([12, 15])
      line('M98 254 C234 313 389 384 410 257 C469 101 193 204 354 114 C488 45 541 267 640 187', '#754e36', 8)
      c.setLineDash([])
      line('M619 151 L684 218 M684 151 L619 218', red, 19)
      star(744, 67, 55, pine)
      break
    case 'winter-1':
      box(201, 49, 438, 315, pine)
      box(217, 65, 406, 283, '#90bbc9')
      dot(499, 125, 43, ivory)
      path('M217 286 Q279 233 442 287 Q541 322 623 242 V348 H217Z', ivory)
      pineTree(326, 311, 1.03)
      pineTree(566, 299, 0.64)
      box(407, 49, 16, 315, pine)
      box(201, 190, 438, 15, pine)
      for (let n = 0; n < 6; n++) {
        const x = n < 3 ? 129 : 711
        sprig(x, 376, 1.48 - n % 3 * 0.24, (n % 3 - 1) * 0.31, '#477869')
        dot(x - 43 + n % 3 * 36, 200 + n % 3 * 41, 12, red)
      }
      break
    case 'winter-2':
      for (let n = 0; n < 55; n++) dot(n * 67 % 785 + 22, n * 91 % 214 + 16, n % 4 + 2, ivory)
      dot(637, 94, 44, gold)
      path('M18 275 Q231 236 394 287 Q663 338 822 259 V357 Q492 391 18 347Z', '#c0d8e2')
      for (let n = 0; n < 5; n++) house(135 + n * 142, 317 - (n % 2) * 34, n % 2 ? 0.85 : 1.14, [red, blue, '#965741', sage, '#b94742'][n])
      pineTree(236, 355, 1.2)
      pineTree(616, 343, 0.77)
      path('M18 347 Q307 309 417 341 Q650 369 822 314 V359 Q599 407 18 373Z', ivory)
      break
    case 'winter-3':
      for (let n = 0; n < 19; n++) {
        at(67 + n * 39, 39, 1, 0.51, () => box(-10, -21, 22, 40, n % 2 ? red : blue))
        at(67 + n * 39, 379, 1, 0.51, () => box(-10, -21, 22, 40, n % 2 ? red : blue))
      }
      letter(0.82, -0.09)
      pineTree(674, 302, 1.18)
      sprig(136, 337, 1.13, -0.28)
      break
    case 'winter-4':
      box(206, 117, 427, 241, '#d39269')
      box(189, 110, 461, 29, '#9a5245')
      path('M263 358 V266 Q263 168 420 166 Q578 168 578 266 V358Z', '#462d34')
      path('M325 347 C306 302 377 285 355 239 Q403 269 404 289 Q450 244 438 191 Q551 300 483 347Z', red)
      path('M380 347 Q385 321 435 277 Q480 335 447 347Z', gold)
      box(196, 354, 450, 15, ivory)
      pineTree(694, 370, 1.55)
      star(694, 55, 37, gold)
      for (let i = 0; i < 6; i++) dot(232 + i * 74, 106, 22, i % 2 ? red : sage)
      break
    case 'birth-1':
      at(420, 211, 1, -0.07, () => {
        box(-277, -142, 565, 300, '#ce9771')
        box(-256, -155, 535, 293, '#fffdf5')
        for (let i = 0; i < 7; i++) line('M-289 ' + (-118 + 39 * i) + ' h60', plum, 9)
        path('M-154 -71 Q-55 -149 18 -53 Q70 -8 34 48 Q-9 99 -145 87Z', rose)
        dot(-120, -40, 35, ivory)
        line('M-127 -44 Q-119 -36 -111 -44', plum, 3)
        path('M-152 -2 L-80 -8 L-137 74Z', sage)
        for (let n = 0; n < 4; n++) box(80, -66 + n * 36, n === 3 ? 87 : 151, 5, '#d6bc9d')
      })
      break
    case 'birth-2':
      dot(420, 211, 189, '#b37b4c')
      dot(420, 211, 177, ivory)
      for (let i = 0; i < 11; i++) for (let j = 0; j < 11; j++) {
        const d = Math.abs(i - 5)
        if ((j < 2 && (d < 2 - j || d > 3 + j)) || j > 10 - d) continue
        at(310 + i * 22, 111 + j * 21, 1, 0, () => line('M-7 -7 L7 7 M7 -7 L-7 7', (i + j) % 4 ? red : rose, 5))
      }
      sprig(214, 364, 1.18, -0.43)
      sprig(626, 364, 1.18, 0.43)
      line('M489 304 C607 451 818 370 755 259 Q720 203 680 242', red, 4)
      line('M679 243 L774 137', plum, 5)
      break
    case 'birth-3': {
      const points = [[57, 284], [157, 145], [316, 206], [460, 110], [555, 228], [719, 304], [778, 209], [701, 133], [555, 228]]
      line('M' + points.map((point) => point.join(' ')).join(' L'), '#f4c985', 3)
      for (let n = 0; n < 59; n++) dot(n * 67 % 785 + 22, n * 91 % 354 + 16, n % 3 + 1, ivory)
      points.forEach(([x, y], i) => star(x, y, 23 + i % 3 * 11, ivory))
      dot(318, 106, 88, gold)
      dot(346, 84, 83, paper)
      break
    }
    case 'birth-4':
      at(422, 216, 1, -0.24, () => {
        path('M-86 145 C-145 73 -161 -16 -184 -51 C-196 -91 -164 -111 -139 -70 L-86 -18 L-105 -136 Q-100 -176 -74 -159 L-34 -46 L-34 -162 Q-22 -207 2 -168 L21 -46 L46 -151 Q68 -180 82 -143 L71 -29 L113 -104 Q149 -128 148 -83 L126 60 Q108 167 20 168Z', '#d07160')
        line('M-67 38 Q-24 13 53 53 M-49 90 Q16 52 73 107', '#ed9986', 11)
      })
      for (let i = 0; i < 11; i++) {
        const a = i * 0.59
        oval(421 + Math.sin(a) * 317, 210 + Math.cos(a) * 167, 14, 7, '#cd796b', a)
      }
      break
    case 'christening-1':
      for (const flip of [1, -1]) at(420, 365, 1, 0, () => {
        c.scale(flip, 1)
        line('M0 0 C105 -18 220 -48 272 -272', pine)
        for (let i = 0; i < 5; i++) {
          const a = i * 0.31
          const x = Math.sin(a) * 241 + 30
          const y = Math.cos(a) * 272 - 289
          oval(x, y - 54, 60, 16, sage, a - 1.3)
          oval(x + 54, y - 15, 54, 13, '#94a979', -a * 0.47)
          dot(x + 18, y - 28, 12, '#a98b59')
        }
      })
      bloom(422, 202, 80, '#e3bdb3')
      break
    case 'christening-2':
      for (let n = 0; n < 4; n++) {
        const edge = n * 8
        line('M' + (55 + edge) + ' 362 V65 H' + (785 - edge) + ' V362', '#9c8460', 2)
      }
      path('M421 321 Q299 227 144 288 V125 Q304 95 421 171 Q529 95 694 125 V288 Q552 227 421 321', ivory, ink, 5)
      line('M421 171 V321 M183 167 Q302 147 383 196 M183 207 Q302 187 383 236', ink, 3)
      sprig(547, 248, 0.6, 0.45)
      break
    case 'custom-1':
      for (let i = 0; i < 3; i++) {
        const x = 151 + i * 269
        box(x - 126, 50, 252, 320, ivory)
        if (i === 0) mountains(x, 191, 0.72)
        if (i === 1 && !data.photo) { box(x - 109, 71, 218, 243, '#f2d8be'); sprig(x, 303, 1.1, 0.18) }
        if (i === 2) { box(x - 109, 71, 218, 243, '#f1c59e'); dot(x, 177, 64, red); box(x - 109, 193, 218, 121, blue) }
      }
      break
    case 'custom-2':
      sprig(247, 352, 1.27, -0.58)
      sprig(597, 352, 1.32, 0.47, '#5e9075')
      box(246, 165, 348, 217, '#d7a55c')
      box(223, 128, 394, 69, '#f5c77a')
      for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) star(289 + i * 87, 231 + j * 58, 12, ivory)
      box(391, 128, 58, 254, red)
      ribbon(420, 126, 1.13)
      break
    case 'custom-3':
      at(267, 176, 1, -0.15, () => { box(-161, -119, 320, 260, ivory); mountains(0, 0, 0.92) })
      at(529, 249, 1, 0.17, () => {
        box(-150, -115, 302, 232, plum)
        bloom(0, 0, 108, rose)
        box(-52, -143, 111, 54, '#f7d365dd')
      })
      path('M728 34 L737 87 L784 58 L755 107 L820 118 L759 131 L786 180 L731 148 L719 212 L709 151 L661 181 L688 126 L623 118 L689 107 L654 55 L711 87Z', red)
      break
    case 'custom-4':
      streamers()
      line('M145 311 Q319 181 326 296 C335 418 225 269 348 170 C498 32 612 77 553 224 C505 339 416 222 675 287', plum, 12)
      at(406, 189, 1, -0.28, () => {
        path('M-109 139 L0 -132 L104 139 Q0 168 -109 139', red)
        line('M-69 45 L40 -11 M-89 99 L62 39 M-65 144 L77 96', gold, 22)
        bloom(0, -117, 41, sage)
      })
      break
    case 'family-1':
      sprig(259, 331, 1.38, -0.64)
      sprig(566, 337, 1.29, 0.77)
      letter(0.98, 0.06)
      break
    case 'family-2':
      path('M69 64 Q241 27 420 75 Q626 25 774 69 V366 Q618 340 420 384 Q244 338 69 366Z', '#b3845c')
      path('M79 45 Q222 12 420 53 Q624 9 758 48 V341 Q598 309 420 351 Q229 306 79 341Z', ivory)
      line('M419 56 V348', '#d7b897', 8)
      mountains(246, 183, 0.91)
      sprig(581, 280, 0.91, -0.24)
      bloom(536, 115, 52, red)
      line('M493 293 H691', '#c4aa85', 4)
      break
    case 'family-3':
      path('M351 385 Q424 344 402 267 Q362 216 201 212 Q358 186 403 218 L415 68 L440 229 Q530 159 637 192 Q530 197 450 284 Q411 339 498 385Z', '#916347')
      for (const [x, y, r] of [[225, 146, 97], [590, 145, 114], [412, 92, 81], [698, 241, 53], [136, 258, 69]]) {
        dot(x, y, r, sage)
        bloom(x, y, r * 0.55, ivory)
      }
      break
    case 'memory-1':
      if (data.photo) break
      at(415, 209, 1, -0.08, () => {
        box(-235, -166, 470, 340, '#e4d7bf')
        box(-243, -173, 470, 340, '#fff')
        mountains(-8, -25, 1.24)
        box(-69, -191, 141, 37, '#ebbb7799')
      })
      break
    case 'memory-2':
      dot(420, 208, 190, '#182c39')
      for (let r = 65; r <= 187; r += 16) {
        c.beginPath()
        c.arc(420, 208, r, 0, 2 * Math.PI)
        c.lineWidth = 2
        c.strokeStyle = '#527080'
        c.stroke()
      }
      dot(420, 208, 79, red)
      dot(420, 208, 14, paper)
      for (let i = 0; i < 12; i++) {
        const h = 16 + Math.abs(Math.sin(i * 4)) * (i + 1) * 13
        for (const flip of [1, -1]) box(415 + flip * (390 - i * 16), 208 - h / 2, 9, h, gold)
      }
      break
    case 'memory-3':
      at(420, 209, 1, -0.22, () => {
        path('M-270 70 Q-101 -162 274 -107 Q128 39 26 39 L55 7 L-61 63 L-19 18 Q-93 72 -270 70Z', '#438179')
        line('M-356 87 Q-43 27 189 -77', ink, 7)
        line('M-136 38 L-75 -48 M-39 9 L45 -72 M67 -24 L126 -73', '#bcd3ad', 5)
      })
      line('M95 363 Q150 337 188 359 T288 359 T463 362 H737', '#8e392a', 5)
      break
    case 'year-1':
      line('M41 222 H799', pine)
      for (let n = 1; n <= 13; n++) {
        const x = 39 + (n - 1) * 63
        const current = n === (data.month ?? 1)
        dot(x, 222, current ? 31 : 12, n <= (data.month ?? 1) ? red : sage)
        if (current) { line('M' + x + ' 181 V89', pine); star(x, 75, 43, red) }
        number(n === 13 ? '1г' : String(n), x, 305, 32, ink)
      }
      break
    case 'year-2':
      box(219, 75, 402, 320, '#d4a774')
      box(206, 62, 402, 320, ivory)
      box(206, 62, 402, 83, red)
      for (let i = 0; i < 6; i++) box(250 + i * 61, 34, 12, 63, ink)
      number(data.month === 13 ? '1 год' : String(data.month || 1), 406, 274, data.month === 13 ? 132 : 248, ink)
      break
    case 'year-3':
      for (const i of [0, 1]) at(231 + i * 376, 210, 1, (i - 0.5) * 0.14, () => {
        box(-184, -159, 368, 321, ivory)
        if (i && data.photo) return
        if (i) mountains(0, -23)
        else { box(-155, -132, 310, 218, '#f5ca9e'); dot(-34, -42, 44, red); cloud(41, 46, 1) }
      })
      break
    case 'year-4':
      cloud(190, 166, 1.41)
      cloud(673, 287, 1.32)
      path('M385 307 C265 221 250 40 416 30 C593 33 564 229 461 307Z', red)
      path('M402 307 Q281 91 416 30 Q557 91 441 307Z', gold)
      path('M415 306 Q372 99 416 30 Q476 95 426 306Z', ivory)
      line('M386 301 L399 347 H445 L459 301', plum, 6)
      box(387, 336, 70, 56, '#ae7345')
      break
    case 'welcome-1':
      path('M242 384 V185 A177 166 0 0 1 596 185 V384Z', '#386952')
      path('M266 383 V182 A153 142 0 0 1 571 182 V383Z', '#b1d5de')
      dot(494, 146, 49, gold)
      cloud(475, 270, 0.91)
      path('M266 382 V180 Q277 85 406 69 L406 321Z', pine)
      dot(383, 214, 12, gold)
      sprig(656, 373, 1.34, 0.39)
      sprig(172, 373, 1.05, -0.36)
      break
    case 'welcome-2':
      dot(612, 128, 83, '#efac55')
      path('M221 286 H607 L523 358 H290Z', red)
      path('M415 269 H246 L415 41Z', ivory)
      path('M434 57 L578 269 H434Z', gold)
      for (let n = 0; n < 2; n++) at(14, 334 + n * 38, 1, 0, () =>
        line('M0 0 Q52 38 104 0 T208 0 T312 0 T416 0 T520 0 T624 0 T728 0 T812 0', '#8bc1bd', 10))
      break
    case 'question-1':
      at(420, 216, 1, 0.068, () => {
        box(-262, -137, 533, 309, '#df9462')
        box(-275, -148, 532, 307, '#fffcf0')
        for (let n = 0; n < 9; n++) box(-239 + n * 57, -178, 14, 59, pine)
        for (let n = 0; n < 5; n++) box(-226, -69 + n * 43, 265, 4, '#a8c7c3')
        number('?', 153, 27, 249, red)
      })
      break
    case 'question-2':
      line('M63 349 Q401 300 782 346', plum, 9)
      bird(253, 223, 0.04, 1, '#cb6256')
      bird(591, 218, -0.03, -1, '#54817a')
      for (let i = 0; i < 3; i++) dot(390 + i * 35, 91 - Math.sin(i * 1.58) * 15, 10, plum)
      break
  }
}

export function drawMargin(c: CanvasRenderingContext2D, t: Template, height: number) {
  c.save()
  const pin = (x: number, y: number, r: number, color: string) => {
    c.fillStyle = color
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    c.fill()
  }
  for (const flip of [false, true]) {
    c.save()
    if (flip) { c.translate(1080, 0); c.scale(-1, 1) }
    switch (t.id) {
      case 'birthday-4':
        c.fillStyle = '#93ac7b'
        c.fill(new Path2D('M0 0 H275 Q254 41 149 14 Q187 83 92 25 Q102 83 33 67 Q72 131 15 163 Q79 217 0 309Z'))
        for (const [x, y] of [[37, 39], [121, 34], [28, 152]]) {
          for (let i = 0; i < 6; i++) pin(x + Math.sin(i * 1.05) * 15, y + Math.cos(i * 1.05) * 15, 11, '#cc675f')
          pin(x, y, 8, '#f2c570')
        }
        break
      case 'birthday-5':
      case 'birth-3':
        for (let i = 0; i < 23; i++) {
          const y = 40 + (height - 110) * (i / 23)
          const x = t.id === 'birth-3' ? 18 + i * 13 % 40 : 53 + i % 2 * 6
          pin(x, y, i % 6 === 1 ? 7 : 3, i % 5 === 1 ? t.accent : t.ink)
        }
        break
      case 'birthday-7':
        for (let n = 0; n < 3; n++) {
          c.fillStyle = n === 1 ? t.accent : t.ink
          c.fillRect(15 + n * 13, 0, n === 1 ? 9 : 4, height)
        }
        break
      case 'birthday-8':
        c.strokeStyle = '#996135'
        c.lineWidth = 2
        for (let i = 0; i < height / 54; i++) {
          c.beginPath()
          c.moveTo(34, 34 + i * 54)
          c.lineTo(i % 3 ? 46 : 61, 34 + i * 54)
          c.stroke()
        }
        break
    }
    c.restore()
  }
  c.restore()
}
