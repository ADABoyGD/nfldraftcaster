// 1200x630 DraftCaster news share cards via @vercel/og.
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, validHeadshots } = require('./news-share');

const WIDTH = 1200;
const HEIGHT = 630;

function fontFile(name) {
  return fs.readFileSync(path.join(ROOT, 'assets/fonts', name));
}

function headlineSize(text) {
  const len = String(text || '').length;
  if (len > 96) return 40;
  if (len > 78) return 46;
  if (len > 60) return 52;
  return 58;
}

async function fetchDataUri(url, fallbackType) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error('fetch ' + url + ' HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get('content-type') || fallbackType || 'application/octet-stream';
  return 'data:' + type.split(';')[0] + ';base64,' + buf.toString('base64');
}

function localDataUri(file, type) {
  if (!fs.existsSync(file)) return '';
  return 'data:' + type + ';base64,' + fs.readFileSync(file).toString('base64');
}

async function loadLogo(origin) {
  const decoded = localDataUri(path.join(ROOT, 'assets/draftcaster-icon.jpg'), 'image/jpeg')
    || localDataUri(path.join(ROOT, 'assets/draftcaster-logo.jpg'), 'image/jpeg');
  if (decoded) return decoded;
  try {
    return await fetchDataUri(origin + '/assets/draftcaster-icon.jpg', 'image/jpeg');
  } catch (_) {
    try {
      return await fetchDataUri(origin + '/assets/draftcaster-logo.jpg', 'image/jpeg');
    } catch (__) {
      return '';
    }
  }
}

async function loadHeadshots(story) {
  const shots = validHeadshots(story.media).slice(0, 3);
  const loaded = [];
  for (const shot of shots) {
    try {
      loaded.push({
        name: shot.name || 'Prospect',
        src: await fetchDataUri(shot.url, 'image/png'),
      });
    } catch (_) {}
  }
  return loaded;
}

function el(type, style, children, extra) {
  const props = Object.assign({ style }, extra || {});
  if (children !== undefined) props.children = children;
  return { type, props };
}

function headshotNode(shot, size) {
  return el('div', {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    marginRight: 18,
  }, [
    el('img', {
      width: size,
      height: size,
      borderRadius: 28,
      objectFit: 'cover',
      border: '4px solid #c8a84b',
      backgroundColor: '#0b213d',
    }, undefined, { src: shot.src, width: size, height: size }),
    el('div', {
      marginTop: 10,
      color: '#e8c766',
      fontSize: 20,
      fontFamily: 'Inter',
      fontWeight: 700,
      maxWidth: size + 12,
      textAlign: 'center',
    }, shot.name),
  ]);
}

function cardElement(story, logoSrc, shots) {
  const hasShots = shots.length > 0;
  const size = shots.length > 2 ? 168 : shots.length === 2 ? 196 : 248;
  const names = shots.map(s => s.name).filter(Boolean).join('  ·  ');
  const left = hasShots
    ? el('div', {
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        marginRight: 36,
      }, shots.map(shot => headshotNode(shot, size)))
    : el('div', {
        display: 'flex',
        width: 12,
        height: 280,
        backgroundColor: '#c8a84b',
        marginRight: 36,
        borderRadius: 8,
      });

  return el('div', {
    width: WIDTH,
    height: HEIGHT,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: '#071c31',
    color: '#eef4ff',
    fontFamily: 'Inter',
    position: 'relative',
  }, [
    el('div', {
      display: 'flex',
      height: 10,
      width: '100%',
      backgroundColor: '#c8a84b',
    }),
    el('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '28px 48px 8px',
    }, [
      el('div', { display: 'flex', flexDirection: 'row', alignItems: 'center' }, [
        logoSrc
          ? el('img', {
              width: 72,
              height: 72,
              borderRadius: 16,
              marginRight: 16,
              objectFit: 'cover',
            }, undefined, { src: logoSrc, width: 72, height: 72 })
          : el('div', {
              display: 'flex',
              width: 72,
              height: 72,
              borderRadius: 16,
              marginRight: 16,
              backgroundColor: '#c8a84b',
            }),
        el('div', { display: 'flex', flexDirection: 'column' }, [
          el('div', {
            fontFamily: 'Oswald',
            fontSize: 34,
            letterSpacing: 1.4,
            color: '#ffffff',
          }, 'DRAFTCASTER'),
          el('div', {
            fontSize: 18,
            letterSpacing: 2.2,
            color: '#e8c766',
            fontWeight: 700,
          }, 'NFL DRAFT NEWS'),
        ]),
      ]),
      el('div', {
        display: 'flex',
        backgroundColor: '#17365c',
        color: '#e8c766',
        fontSize: 20,
        fontWeight: 700,
        letterSpacing: 1.4,
        padding: '8px 16px',
        borderRadius: 999,
      }, String(story.category || 'News').toUpperCase()),
    ]),
    el('div', {
      display: 'flex',
      flexDirection: 'row',
      alignItems: 'center',
      flexGrow: 1,
      padding: '12px 48px 8px',
    }, [
      left,
      el('div', {
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        justifyContent: 'center',
      }, [
        el('div', {
          fontFamily: 'Oswald',
          fontSize: headlineSize(story.headline),
          lineHeight: 1.12,
          color: '#ffffff',
        }, story.headline),
        names
          ? el('div', {
              marginTop: 18,
              fontSize: 24,
              color: '#bcd0ea',
            }, names)
          : el('div', {
              marginTop: 18,
              fontSize: 24,
              color: '#bcd0ea',
            }, 'Verified DraftCaster news'),
      ]),
    ]),
    el('div', {
      display: 'flex',
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '0 48px 28px',
    }, [
      el('div', {
        color: '#e8c766',
        fontSize: 22,
        fontWeight: 700,
        letterSpacing: 1.2,
      }, 'NFLDRAFTCASTER.COM'),
      el('div', {
        color: '#9fb6cf',
        fontSize: 20,
      }, 'Verified NFL Draft news'),
    ]),
  ]);
}

async function renderOgPng(story, origin) {
  const { ImageResponse } = await import('@vercel/og');
  const [logoSrc, shots] = await Promise.all([
    loadLogo(origin || 'https://nfldraftcaster.com'),
    loadHeadshots(story),
  ]);
  const image = new ImageResponse(cardElement(story, logoSrc, shots), {
    width: WIDTH,
    height: HEIGHT,
    fonts: [
      { name: 'Oswald', data: fontFile('Oswald-Bold.ttf'), weight: 700, style: 'normal' },
      { name: 'Inter', data: fontFile('Inter-Regular.ttf'), weight: 400, style: 'normal' },
      { name: 'Inter', data: fontFile('Inter-Bold.ttf'), weight: 700, style: 'normal' },
    ],
  });
  return Buffer.from(await image.arrayBuffer());
}

module.exports = {
  WIDTH,
  HEIGHT,
  renderOgPng,
};
