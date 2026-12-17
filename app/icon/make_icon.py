"""Train DAS app icon: the map's train seen from above, on its track, amber cab and stripes
on the brand green. Writes full.svg (iOS / legacy Android), bg.svg + fg.svg (Android adaptive)."""
BRAND, AMBER = "#0f3b34", "#f2a516"

def track(w=1024, h=1024, k=1.0):
    cx = w / 2; g = 300 * k  # rail spacing
    out = [f'<rect width="{w}" height="{h}" fill="{BRAND}"/>',
           f'<radialGradient id="glow" cx=".5" cy=".38" r=".7"><stop offset="0" stop-color="#17574c"/><stop offset="1" stop-color="{BRAND}"/></radialGradient>',
           f'<rect width="{w}" height="{h}" fill="url(#glow)"/>']
    step = round(92 * k)
    for y in range(-40, h + 60, step):  # sleepers
        out.append(f'<rect x="{cx - g/2 - 70*k}" y="{y}" width="{g + 140*k}" height="{34*k}" rx="{8*k}" fill="#0b2e28" opacity=".9"/>')
    for x in (cx - g / 2, cx + g / 2):  # rails
        out.append(f'<rect x="{x - 11*k}" y="0" width="{22*k}" height="{h}" fill="#4fb3a1"/>')
    return "\n".join(out)

def train(s, x0, y0):
    """the map marker (34 x 104, nose up), cab in amber for the icon"""
    return f'''<g transform="translate({x0} {y0}) scale({s})">
  <defs>
    <linearGradient id="b" x1="0" x2="1"><stop offset="0" stop-color="#c9d3cf"/><stop offset=".2" stop-color="#ffffff"/><stop offset=".8" stop-color="#ffffff"/><stop offset="1" stop-color="#c3cdc9"/></linearGradient>
    <linearGradient id="gl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f6f7d"/><stop offset="1" stop-color="#0e1c21"/></linearGradient>
  </defs>
  <ellipse cx="17" cy="60" rx="17" ry="52" fill="#04120f" opacity=".35"/>
  <path d="M5 34 C5 14 10 4 17 2 C24 4 29 14 29 34 V140 H5 Z" fill="url(#b)" stroke="#0a2a24" stroke-width=".9"/>
  <path d="M5.6 30 C6.5 15 11 6.5 17 4.6 C23 6.5 27.5 15 28.4 30 C24 27.6 10 27.6 5.6 30 Z" fill="{AMBER}"/>
  <path d="M9 22.5 C10.5 14 13.5 9.6 17 8.6 C20.5 9.6 23.5 14 25 22.5 C21 21 13 21 9 22.5 Z" fill="url(#gl)"/>
  <path d="M11.5 14.8 Q14 11.2 17 10.8" stroke="#fff" stroke-opacity=".6" stroke-width="1" fill="none" stroke-linecap="round"/>
  <circle cx="9.6" cy="27.2" r="1.3" fill="#fff6d6"/><circle cx="24.4" cy="27.2" r="1.3" fill="#fff6d6"/>
  <rect x="5" y="31" width="2.6" height="110" rx="1" fill="{AMBER}"/>
  <rect x="26.4" y="31" width="2.6" height="110" rx="1" fill="{AMBER}"/>
  <rect x="11" y="38" width="12" height="9" rx="2.5" fill="#dfe6e3" stroke="#a9b6b1" stroke-width=".8"/>
  <path d="M12 56 L17 51.5 L22 56 L17 60.5 Z" fill="none" stroke="#33443e" stroke-width="1.3"/>
  <path d="M17 51.5 V47" stroke="#33443e" stroke-width="1"/>
  <rect x="11" y="68" width="12" height="7" rx="2.5" fill="#dfe6e3" stroke="#a9b6b1" stroke-width=".8"/>
</g>'''

def svg(body, w=1024, h=1024):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{body}</svg>'

s = 10.6  # train width 34*s
open("full.svg", "w").write(svg(track() + train(s, 512 - 17 * s, 150)))
# Android adaptive (108 dp, 72 dp visible): the track as the background, the train smaller in the safe zone
s2 = 7.2
open("bg.svg", "w").write(svg(track(k=s2 / s)))
open("fg.svg", "w").write(svg(train(s2, 512 - 17 * s2, 270)))

# legacy round icon (Android before 8): the full icon in a circle
body = track() + train(s, 512 - 17 * s, 150)
open("round.svg", "w").write(svg(f'<defs><clipPath id="c"><circle cx="512" cy="512" r="512"/></clipPath></defs><g clip-path="url(#c)">{body}</g>'))
