import React, { useState } from 'react';
import type { InboxEntry, RealmSnapshot } from '@hex-and-dagger/game-core';
import { Bell, BellRing, ChevronRight, Crown, Inbox, ListTodo } from 'lucide-react';
import { alertState, toggleAlerts } from '../lib/alerts';
import { crownGoal, seasonStatus, until, type AgendaItem } from '../lib/season';

interface TodayPanelProps {
  snapshot: RealmSnapshot;
  myAddress: string | null;
  nowMs: number;
  agenda: AgendaItem[];
  inbox: InboxEntry[];
  /** Entries newer than this happened since the last visit. */
  lastSeenId: number;
  onFocusTile: (q: number, r: number) => void;
}

/** First stop for a returning lord: how the season stands, what to do, and what happened. */
export const TodayPanel: React.FC<TodayPanelProps> = ({
  snapshot, myAddress, nowMs, agenda, inbox, lastSeenId, onFocusTile,
}) => {
  const [alerts, setAlerts] = useState(alertState);
  const season = seasonStatus(snapshot, nowMs);
  const goal = crownGoal(snapshot);
  const ranked = Object.values(snapshot.lords).sort((a, b) => b.essence - a.essence || (b.deeds ?? 0) - (a.deeds ?? 0) || b.victories - a.victories);
  const rank = ranked.findIndex((l) => l.address === myAddress);
  const me = rank >= 0 ? ranked[rank]! : null;
  const deeds = snapshot.tiles.filter((t) => t.owner === myAddress).length;
  const leader = ranked[0];
  const unseen = inbox.filter((e) => e.id > lastSeenId).length;

  return (
    <>
      <section className="game-card today-card">
        <h2 className="today-heading" style={{ color: '#fde047' }}>
          <Crown size={15} aria-hidden="true" /> {season.long}
        </h2>
        {season.progress !== null && (
          <div className="crown-race-track" role="progressbar" aria-label="Season progress" aria-valuenow={Math.round(season.progress * 100)}>
            <div className="crown-race-fill" style={{ width: `${season.progress * 100}%` }} />
          </div>
        )}
        {me && (
          <div className="today-stats">
            <div><b>#{rank + 1}</b><span>of {Math.max(ranked.length, snapshot.totalLordCount ?? 0)}</span></div>
            <div><b>{Math.floor(me.essence).toLocaleString()}</b><span>Essence</span></div>
            <div><b>{deeds}</b><span>{deeds === 1 ? 'Deed' : 'Deeds'}</span></div>
          </div>
        )}
        {snapshot.activeCataclysm && (
          <p className="today-note">
            <b style={{ color: '#fbcfe8' }}>{snapshot.activeCataclysm.name}</b>, {until(snapshot.activeCataclysm.endsAt, nowMs)} left:{' '}
            {snapshot.activeCataclysm.desc}
          </p>
        )}
        <p className="today-note">
          Take the Crown with {goal.text}.
          {snapshot.seasonEndsAt ? ' If nobody does, the most Essence wins.' : ''}
          {me && leader && Math.floor(leader.essence - me.essence) > 0
            ? ` ${leader.callsign} leads by ${Math.max(0, Math.floor(leader.essence - me.essence)).toLocaleString()}.`
            : ''}
        </p>
      </section>

      <section className="game-card today-card">
        <h2 className="today-heading" style={{ color: '#5eead4' }}>
          <ListTodo size={15} aria-hidden="true" /> Up next
        </h2>
        {agenda.length === 0 ? (
          <p className="today-note">Nothing in motion. Send a march, recruit, or scan the mist.</p>
        ) : (
          <ul className="today-list">
            {agenda.slice(0, 10).map((item) => {
              const when = item.at === undefined ? 'Now' : until(item.at, nowMs);
              const body = (
                <>
                  <span className={`today-dot ${item.tone}`} aria-hidden="true" />
                  <span className="today-title">{item.title}</span>
                  <span className={`mono today-when ${item.tone}`}>{when}</span>
                </>
              );
              return (
                <li key={item.id}>
                  {item.q !== undefined && item.r !== undefined ? (
                    <button type="button" className="today-row" onClick={() => onFocusTile(item.q!, item.r!)}>
                      {body}
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  ) : (
                    <div className="today-row">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {(alerts === 'on' || alerts === 'off') && (
          <button
            type="button"
            className="btn-chunky btn-slate btn-sm"
            aria-pressed={alerts === 'on'}
            onClick={() => void toggleAlerts().then(setAlerts)}
          >
            {alerts === 'on' ? <BellRing size={13} aria-hidden="true" /> : <Bell size={13} aria-hidden="true" />}
            {alerts === 'on' ? 'Alerts are on' : 'Alert me'}
          </button>
        )}
        <p className="today-note">
          {alerts === 'blocked'
            ? 'Alerts are blocked in your browser settings for this site.'
            : alerts === 'unsupported'
              ? 'This browser cannot show alerts, so check back here.'
              : 'Alerts work while the game is open in a tab, even in the background.'}
        </p>
      </section>

      <section className="game-card today-card">
        <h2 className="today-heading" style={{ color: '#f9a8d4' }}>
          <Inbox size={15} aria-hidden="true" /> {unseen > 0 ? 'Since you last looked' : 'Your recent events'}
          {unseen > 0 && <span className="today-count">{unseen} new</span>}
        </h2>
        {inbox.length === 0 ? (
          <p className="today-note">Battles, scouts, pacts and Rift payouts that involve you will show up here.</p>
        ) : (
          <ul className="today-list">
            {inbox.slice(0, 12).map((e) => (
              <li key={e.id} className={`today-event ${e.id > lastSeenId ? 'is-new' : ''}`}>
                <span>{me ? e.summary.replaceAll(`${me.callsign} is `, 'You are ').replaceAll(me.callsign, 'You') : e.summary}</span>
                <span className="mono today-when">{until(nowMs, e.timestamp)} ago</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
};
