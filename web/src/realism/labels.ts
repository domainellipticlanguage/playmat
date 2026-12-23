/** Can artwork, in the 512 × 384 panel centered on each side of a can. */
export function moxE(g: CanvasRenderingContext2D, [name, slogan]: string[], navy: string) {
  const white = '#fffaf0';
  g.save();
  g.translate(-90, -1);
  g.rotate(-Math.PI / 2);
  g.transform(1, 0, -0.16, 1, 0, 0);
  g.lineJoin = 'round';
  g.font = '1000 126px Impact, "Arial Black", sans-serif';
  g.strokeStyle = navy;
  g.lineWidth = 14;
  g.strokeText(name.toUpperCase(), -4, 20, 318);
  g.strokeText(name.toUpperCase(), 0, 13, 318);
  g.fillStyle = white;
  g.fillText(name.toUpperCase(), 0, 13, 318);
  g.font = '1000 27px Georgia, serif';
  const words = slogan.toUpperCase().split(' ');
  g.fillText(words.slice(0, 3).join(' '), 0, 49, 302);
  g.fillText(words.slice(3).join(' '), 0, 76, 302);
  g.restore();

  // Two-color woodcut of a wizard pointing out of the label.
  g.translate(110, 13);
  function print(path: string, color = navy) {
    g.fillStyle = color;
    g.fill(new Path2D(path));
  }
  print('M-87 179 L-72 97 Q-66 60 -35 53 L-53 17 -45 -49 53 -54 68 36 55 52 Q107 71 119 179Z', white);
  print('M-65 180 L-58 96 -30 64 24 92 54 56 93 85 109 180Z');
  // Swept hat and a faceted ruby on its band.
  print('M-91 -36 Q-78 -55 -48 -65 Q-39 -119 -1 -154 L66 -172 24 -140 52 -77 Q72 -75 96 -51 Q50 -21 -91 -36Z');
  print('M-37 -92 L-11 -145 38 -159 -5 -137Z M-43 -71 Q-4 -88 46 -83 L51 -68 Q2 -70 -45 -56Z', white);
  print('M-15 -77 L0 -98 16 -78 0 -57Z');
  print('M-9 -77 L0 -90 10 -78 0 -65Z', '#ff4814');
  print('M-8 -77 L0 -88 0 -76Z', white);
  // Brow, nose and forked beard.
  print('M-53 -33 L-41 9 -34 3 -28 -27 30 -33 40 2 55 -4 44 51 20 99 -4 67 -13 89 -39 41Z');
  print('M-34 -33 L33 -39 28 -6 18 7 -9 15 -28 3Z', white);
  print('M-35 -27 L-7 -21 -11 -15 -28 -18Z M1 -21 L29 -31 23 -20 6 -16Z M-4 -15 L-12 1 2 3 -4 -2Z');
  for (const x of [-20, 13]) {
    g.beginPath();
    g.arc(x, -14, 3.6, 0, 2 * Math.PI);
    g.fill();
  }
  print('M-37 23 Q-24 1 -5 9 20 -2 34 21 L12 14 -5 18 -17 13Z M-23 21 L3 26 26 19 16 70 2 43 -7 60Z', white);
  // Cuff and foreshortened pointing hand.
  print('M-118 180 Q-122 129 -106 94 L-80 45 Q-51 35 -19 76 L-36 137 -11 180Z', navy);
  print('M-111 180 Q-107 94 -77 72 L-30 92 -50 130 -26 180Z', white);
  print('M-111 111 L-115 63 -98 38 Q-95 -3 -65 2 Q-45 4 -46 31 L-28 43 -26 71 -48 107 -77 118Z');
  print('M-104 94 L-106 64 -89 40 Q-88 5 -67 10 Q-53 12 -56 32 L-82 45 -93 64 -80 56 -78 81 -69 86 -73 53 -61 48 -58 77 -51 72 -54 43 -44 42 -36 65 -51 94 -79 109Z', white);
  print('M-87 28 Q-74 38 -57 25 L-66 37 -86 39Z M-105 168 L-94 117 -73 130 -86 135Z');
}

export function cocaBolas(g: CanvasRenderingContext2D, name: string, ink: string) {
  g.fillStyle = ink;
  for (const side of [-1, 1]) {
    g.save();
    g.scale(side, 1);
    g.fill(new Path2D('M18 -62 Q13 -94 51 -125 Q72 -150 38 -176 Q106 -154 82 -118 Q43 -84 46 -64Z'));
    g.restore();
  }
  g.fill(new Path2D('M0 -143 L18 -118 0 -92 -18 -118Z'));
  g.save();
  g.rotate(-0.095);
  g.font = 'bold italic 104px "Snell Roundhand", "URW Chancery L", Georgia, serif';
  g.fillText(name, 0, 25, 346);
  g.fill(new Path2D('M-230 103 C-116 6 32 110 222 34 C42 143 -68 43 -230 103Z'));
  g.restore();
  g.font = 'bold 34px Georgia, serif';
  g.fillText('C O L A', 0, 143);
}

export function redBlast(g: CanvasRenderingContext2D, name: string, ink: string) {
  const [red, ale, blast] = name.toUpperCase().split(' ');
  for (const [radius, color] of [[295, '#d6371b'], [193, '#ff9633'], [136, '#ffda70']] as const) {
    g.beginPath();
    for (let i = 0; i < 44; i++) {
      const a = i * Math.PI / 22 + radius;
      const r = radius * (i % 2 ? 0.43 : 1);
      g.lineTo(1.12 * Math.cos(a) * r, Math.sin(a) * r);
    }
    g.closePath();
    g.fillStyle = color;
    g.fill();
  }
  g.rotate(-0.09);
  g.fillStyle = ink;
  g.strokeStyle = '#4d111d';
  g.lineJoin = 'round';
  g.lineWidth = 14;
  for (const [word, y, size, width] of [[red, -54, 110, 217], [ale, 34, 104, 355], [blast, 128, 110, 308]] as const) {
    g.font = 'italic 1000 ' + size + 'px Impact, sans-serif';
    g.strokeText(word, 0, y, width);
    g.fillText(word, 0, y, width);
  }
}
