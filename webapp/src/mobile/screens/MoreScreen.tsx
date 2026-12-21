import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getProfiles } from '../../api/profiles'
import { getActiveProfileId } from '../../api/client'
import { isDirectStreamEnabled, setDirectStreamEnabled } from '../../api/live'
import { getScreenName, isScreenEnabled, setScreenEnabled, setScreenName } from '../../cast/screenSettings'
import { useAuth } from '../../context/AuthContext'
import { useCast } from '../CastContext'
import { Sheet, TopBar } from '../components'
import { MIcon, type MIconName } from '../icons'
import { setViewOverride } from '../view'
import { InstallCard } from '../InstallHint'

export function MoreScreen() {
  const { switchProfile, logout } = useAuth()
  const cast = useCast()
  const profiles = useQuery({ queryKey: ['m-profiles'], queryFn: getProfiles })
  const profile = profiles.data?.find((p) => p.id === getActiveProfileId())
  const profileName = profile?.name ?? '—'
  const [screenOn, setScreenOn] = useState(isScreenEnabled)
  const [screenName, setName] = useState(getScreenName)
  const [direct, setDirect] = useState(isDirectStreamEnabled)
  const [confirmRevoke, setConfirmRevoke] = useState(false)

  return (
    <>
      <TopBar title="Mehr" />
      <div className="m-scroll m-more">
        <InstallCard />
        <a href="/offline.html" className="m-btn m-btn--outline"><MIcon name="download" />Downloads</a>

        <button type="button" className="m-prof" onClick={switchProfile} aria-label={`Profil ${profileName}, wechseln`}>
          <span className="m-prof__av" style={profile?.avatar_color ? { background: profile.avatar_color } : undefined}>
            {profileName.slice(0, 1).toUpperCase()}
          </span>
          <span className="m-prof__tx">
            <strong>{profileName}</strong>
            <span>Profil wechseln</span>
          </span>
          <MIcon name="chevron" className="m-muted2" />
        </button>

        <h3 className="m-sub">Wiedergabe</h3>
        <div className="m-group">
          <Row
            icon="tv"
            title="Abspielen auf"
            sub="Fernseher wählen – Folgen starten dann dort"
            value={cast.target?.name ?? 'Dieses Handy'}
            onClick={() => cast.setSheetOpen(true)}
          />
          <Row
            icon="play"
            title="Direkt streamen"
            sub="Folgen sofort starten, ohne sie zuerst herunterzuladen"
            switchOn={direct}
            onClick={() => {
              setDirectStreamEnabled(!direct)
              setDirect(!direct)
            }}
          />
        </div>

        <h3 className="m-sub">Dieses Handy als Bildschirm</h3>
        <div className="m-group">
          <Row
            icon="phone"
            title="Als Bildschirm verfügbar"
            sub="Ein anderes Gerät kann Folgen auf diesem Handy starten – wie bei einem Fernseher."
            switchOn={screenOn}
            onClick={() => {
              setScreenEnabled(!screenOn)
              setScreenOn(!screenOn)
            }}
          />
          {screenOn && (
            <div className="m-group__field">
              <label htmlFor="m-screen-name">Name des Bildschirms</label>
              <input
                id="m-screen-name"
                className="m-input"
                value={screenName}
                maxLength={60}
                placeholder="Name"
                onChange={(e) => setName(e.target.value)}
                onBlur={() => {
                  setScreenName(screenName)
                  setName(getScreenName())
                }}
              />
            </div>
          )}
        </div>

        <h3 className="m-sub">Anzeige</h3>
        <div className="m-group">
          <Row
            icon="tv"
            title="Zur TV-Ansicht wechseln"
            sub="Die große Ansicht wie am Fernseher, mit Seitenleiste."
            onClick={() => setViewOverride('classic')}
          />
        </div>

        <h3 className="m-sub">Verbindung</h3>
        <div className="m-group">
          <Row
            icon="logout"
            title="Zugriff widerrufen"
            sub="Dieser Browser ist über die Geräte-Freigabe mit dem Server verbunden."
            danger
            onClick={() => setConfirmRevoke(true)}
          />
        </div>

        <p className="m-muted m-more__footer">RedStream im Browser</p>
      </div>

      {confirmRevoke && (
        <Sheet title="Zugriff widerrufen?" onClose={() => setConfirmRevoke(false)}>
          <p className="m-sheet__text">
            Dieser Browser wird vom Server getrennt. Für neuen Zugriff muss er am Server erneut freigegeben werden.
          </p>
          <button type="button" className="m-btn m-btn--danger m-btn--block" onClick={logout}>
            Zugriff widerrufen
          </button>
          <button type="button" className="m-btn m-btn--outline m-btn--block m-sheet__second" onClick={() => setConfirmRevoke(false)}>
            Abbrechen
          </button>
        </Sheet>
      )}
    </>
  )
}

/** One 56px row of a grouped list: icon, title + hint, value / switch / chevron. */
function Row({
  icon,
  title,
  sub,
  value,
  switchOn,
  danger,
  onClick,
}: {
  icon: MIconName
  title: string
  sub?: string
  value?: ReactNode
  switchOn?: boolean
  danger?: boolean
  onClick: () => void
}) {
  const isSwitch = switchOn !== undefined
  return (
    <button
      type="button"
      className={'m-row2' + (danger ? ' danger' : '')}
      role={isSwitch ? 'switch' : undefined}
      aria-checked={isSwitch ? switchOn : undefined}
      onClick={onClick}
    >
      <span className="m-row2__ic">
        <MIcon name={icon} size={20} />
      </span>
      <span className="m-row2__tx">
        <strong>{title}</strong>
        {sub && <small>{sub}</small>}
      </span>
      {value !== undefined && <span className="m-row2__val">{value}</span>}
      {isSwitch ? <span className={'m-switch' + (switchOn ? ' on' : '')} aria-hidden="true" /> : <MIcon name="chevron" className="m-muted2" />}
    </button>
  )
}
