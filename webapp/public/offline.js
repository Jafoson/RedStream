const cacheName = 'redstream-offline-media-v1'
const statusLine = document.getElementById('status')
const items = document.getElementById('items')
const video = document.querySelector('video')
let playing = ''

async function render() {
  const profile = localStorage.getItem('rstv_profile_id')
  if (!localStorage.getItem('rstv_token') || !profile) {
    statusLine.textContent = 'Öffne RedStream online und melde dich an, um deine Downloads zu sehen.'
    return
  }
  const cache = await caches.open(cacheName)
  const entries = (await cache.keys()).filter(request =>
    new URL(request.url).pathname.startsWith('/offline-media/' + encodeURIComponent(profile) + '/'))
  items.replaceChildren()
  statusLine.textContent = entries.length ? '' : 'Noch keine Folgen auf diesem Gerät gespeichert.'
  for (const request of entries.reverse()) {
    const response = await cache.match(request)
    if (!response) continue
    const title = decodeURIComponent(response.headers.get('X-Title') || '')
    const subtitle = decodeURIComponent(response.headers.get('X-Episode') || '')
    const item = document.createElement('div')
    item.className = 'entry'
    const play = document.createElement('button')
    play.className = 'play'
    play.textContent = title
    const detail = document.createElement('small')
    detail.textContent = subtitle
    play.append(detail)
    play.onclick = () => {
      document.querySelector('.player').hidden = false
      document.getElementById('now-playing').textContent = title + ' · ' + subtitle
      playing = request.url
      video.src = playing
      video.play().catch(() => { statusLine.textContent = 'Tippe im Player auf Wiedergabe.' })
      video.scrollIntoView({ block: 'center' })
    }
    const remove = document.createElement('button')
    remove.textContent = 'Löschen'
    remove.setAttribute('aria-label', title + ' · ' + subtitle + ' löschen')
    remove.onclick = async () => {
      if (playing === request.url) {
        video.pause()
        video.removeAttribute('src')
        video.load()
        document.querySelector('.player').hidden = true
        playing = ''
      }
      await cache.delete(request)
      await render()
    }
    item.append(play, remove)
    items.append(item)
  }
}
video.addEventListener('error', () => { statusLine.textContent = 'Dieses Video konnte nicht geöffnet werden.' })
render().catch(() => { statusLine.textContent = 'Der Downloads-Speicher konnte nicht geöffnet werden.' })
