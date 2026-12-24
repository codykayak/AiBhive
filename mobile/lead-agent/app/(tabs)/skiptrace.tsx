import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import {
  exportLeadList,
  fetchCallbacks,
  fetchLeadList,
  fetchLeadLists,
  fetchSkipTraceStatus,
  formatPhoneDisplay,
  importLeadList,
  pollSkipTraceQueue,
  saveLeadDisposition,
  saveLeadRemote,
  skipTraceFamily,
  skipTraceLeads,
} from '../../lib/api';
import { AMBER, CARD, DANGER, GOLD, INK, LINE, MUTED, OK, TEXT } from '../../lib/brand';
import { useApp } from '../../lib/context';
import {
  detectHeaders,
  parseLeadGrid,
  parsedRowsToLeads,
  readLeadSpreadsheetGrid,
} from '../../lib/leadCsvImport';
import { sendSmsNative } from '../../lib/sms';
import { loadTemplates, mergeTemplate, saveTemplates, type SmsTemplate } from '../../lib/smsTemplates';
import type { Lead, LeadList, Relative, TracePhone } from '../../lib/types';

type Pane = 'lists' | 'queue' | 'pipeline';

const FIELDS = ['name', 'firstName', 'lastName', 'address', 'city', 'state', 'zip', 'mailAddress', 'phone', 'notes'] as const;
const OUTCOMES = [
  { id: 'hot', label: 'Hot / Interested' },
  { id: 'callback', label: 'Callback' },
  { id: 'no_answer', label: 'No Answer' },
  { id: 'voicemail', label: 'Left Voicemail' },
  { id: 'dnc', label: 'Not Interested / DNC' },
  { id: 'wrong_number', label: 'Wrong Number' },
];

function phonesFor(lead: Lead): TracePhone[] {
  const traced = lead.skipTrace?.phones || [];
  if (traced.length) return traced;
  const raw = [lead.phone, ...(lead.phones || [])].filter(Boolean);
  return raw.map((number) => ({ number, phone: number, type: 'mobile', dnc: Boolean(lead.dnc || lead.optedOut) }));
}

function relativeName(rel: Relative) {
  return rel.name || rel.fullName || [rel.firstName, rel.lastName].filter(Boolean).join(' ') || 'Relative';
}

function estimateCost(leads: Lead[]) {
  let normal = 0;
  let advanced = 0;
  for (const lead of leads) {
    if (lead.skipTrace?.tracedAt) continue;
    const hasAddr = Boolean((lead.address || lead.propertyAddress) && (lead.city || lead.propertyAddress) && (lead.state || lead.propertyAddress));
    if (!hasAddr) continue;
    const name = `${lead.firstName || ''} ${lead.lastName || ''}`.trim() || lead.name || '';
    if (name.split(/\s+/).filter(Boolean).length >= 2) normal += 1;
    else advanced += 1;
  }
  return { normal, advanced, maxUsd: Math.round((normal * 0.02 + advanced * 0.04) * 100) / 100 };
}

export default function SkipTraceScreen() {
  const { active, leads, importLeads, upsertLead, reloadLeads, canEditLeads } = useApp();
  const businessId = active?.id || 'macrorei';
  const [pane, setPane] = useState<Pane>('lists');
  const [lists, setLists] = useState<LeadList[]>([]);
  const [activeListId, setActiveListId] = useState<string>('');
  const [listLeads, setListLeads] = useState<Lead[]>([]);
  const [status, setStatus] = useState('');
  const [spend, setSpend] = useState('');
  const [queueIndex, setQueueIndex] = useState(0);
  const [note, setNote] = useState('');
  const [callbackAt, setCallbackAt] = useState('');
  const [templates, setTemplates] = useState<SmsTemplate[]>([]);
  const [textOpen, setTextOpen] = useState(false);
  const [textBody, setTextBody] = useState('');
  const [textPhone, setTextPhone] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [grid, setGrid] = useState<string[][]>([]);
  const [listName, setListName] = useState('New list');
  const [callbacks, setCallbacks] = useState<Lead[]>([]);
  const [hot, setHot] = useState<Lead[]>([]);
  const [dealLead, setDealLead] = useState<Lead | null>(null);
  const [askingPrice, setAskingPrice] = useState('');
  const [stageFilter, setStageFilter] = useState('all');

  const visibleLeads = useMemo(() => {
    const pool = listLeads.length ? listLeads : leads.filter((l) => !activeListId || l.listId === activeListId);
    if (stageFilter === 'all') return pool;
    return pool.filter((l) => (l.pipelineStage || 'New') === stageFilter);
  }, [activeListId, leads, listLeads, stageFilter]);

  const queue = visibleLeads.filter((l) => !l.optedOut && l.pipelineStage !== 'Dead' && l.status !== 'dead');
  const current = queue[Math.min(queueIndex, Math.max(0, queue.length - 1))] || null;

  const refresh = useCallback(async () => {
    await reloadLeads();
    try {
      const remote = await fetchLeadLists(businessId);
      setLists(remote.lists || []);
    } catch {
      /* local lists still work */
    }
    try {
      const st = await fetchSkipTraceStatus(businessId);
      setSpend(`Skip trace today $${Number(st.spentTodayUsd || 0).toFixed(2)} / $${Number(st.dailySpendCapUsd || 10).toFixed(2)}`);
    } catch {
      setSpend('');
    }
    try {
      const agenda = await fetchCallbacks(businessId);
      setCallbacks(agenda.callbacks || []);
      setHot(agenda.hot || []);
    } catch {
      setCallbacks(leads.filter((l) => l.callbackAt));
      setHot(leads.filter((l) => l.needsHuman));
    }
    setTemplates(await loadTemplates());
  }, [businessId, leads, reloadLeads]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const openList = async (listId: string) => {
    setActiveListId(listId);
    setQueueIndex(0);
    try {
      const detail = await fetchLeadList(businessId, listId);
      setListLeads(detail.leads || []);
    } catch {
      setListLeads(leads.filter((l) => l.listId === listId));
    }
  };

  const pickFile = async () => {
    if (!canEditLeads) {
      Alert.alert('View only', 'Ask the owner for editor access to upload lists.');
      return;
    }
    const result = await DocumentPicker.getDocumentAsync({
      type: [
        'text/csv',
        'text/comma-separated-values',
        'text/plain',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const nextGrid = await readLeadSpreadsheetGrid(asset.uri, asset.name || 'list.csv', asset.mimeType);
    const detected = detectHeaders(nextGrid);
    setGrid(nextGrid);
    setHeaders(detected.headers);
    setMapping(detected.mapping);
    setListName((asset.name || 'New list').replace(/\.(csv|xlsx|xls)$/i, ''));
    setMapOpen(true);
  };

  const confirmImport = async () => {
    const parsed = parseLeadGrid(grid, { mapping, requirePhone: false });
    if (!parsed.rows.length) {
      Alert.alert('Nothing to import', parsed.errors.join('\n') || 'Map a property address column.');
      return;
    }
    setStatus('Saving list…');
    try {
      const rows = parsed.rows.map((row) => ({
        name: row.name,
        firstName: row.firstName,
        lastName: row.lastName,
        address: row.address,
        city: row.city,
        state: row.state,
        zip: row.zip,
        mailAddress: row.mailAddress,
        phone: row.phone,
        notes: row.notes,
        propertyAddress: row.propertyAddress,
      }));
      const saved = await importLeadList(businessId, { name: listName || 'New list', rows, mapping });
      const local = parsedRowsToLeads(parsed.rows, saved.list?.id, listName);
      await importLeads(local);
      setMapOpen(false);
      setStatus(`Saved ${saved.imported || local.length} leads to ${listName}.`);
      if (saved.list?.id) await openList(saved.list.id);
      await refresh();
    } catch (e) {
      const local = parsedRowsToLeads(parsed.rows, `local-${Date.now()}`, listName);
      await importLeads(local);
      setMapOpen(false);
      setStatus(`Saved on this phone (${local.length}). Server: ${String(e)}`);
    }
  };

  const runSkipTrace = async (targets: Lead[]) => {
    const cost = estimateCost(targets);
    Alert.alert(
      'Skip trace this list?',
      `${cost.normal} named leads at $0.02 and ${cost.advanced} address-only leads at $0.04. Max $${cost.maxUsd.toFixed(2)}. Misses are free. Daily cap $10. Instant 10¢ lookup is never used.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Skip trace',
          onPress: () => {
            void (async () => {
              setStatus('Skip tracing…');
              try {
                const ids = targets.map((l) => l.id);
                const seeds: Record<string, Partial<Lead>> = {};
                for (const lead of targets) seeds[lead.id] = lead;
                let body = await skipTraceLeads(businessId, ids, seeds);
                const deadline = Date.now() + 180000;
                while (body.pending && Date.now() < deadline) {
                  await new Promise((r) => setTimeout(r, 3000));
                  for (const q of body.queues || []) {
                    if (!q.pending && !q.id) continue;
                    const polled = await pollSkipTraceQueue(businessId, q.id);
                    if (!polled.pending) body = { ...body, pending: false };
                  }
                }
                setStatus(`Skip trace finished. ${body.creditsDeducted || 0} credits used.`);
                if (activeListId) await openList(activeListId);
                await refresh();
              } catch (e) {
                setStatus(String(e));
              }
            })();
          },
        },
      ],
    );
  };

  const findFamily = (lead: Lead) => {
    Alert.alert(
      'Find family / relatives?',
      '$0.30/hit (free if no match). Uses the daily $10 skip-trace cap. Best for probate or unreachable owners.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Find family · $0.30',
          onPress: () => {
            void (async () => {
              setStatus('Looking up family…');
              try {
                const result = await skipTraceFamily(businessId, lead.id, lead);
                const next = {
                  ...lead,
                  relatives: result.relatives || [],
                  deceased: result.deceased,
                  ownerAge: result.ownerAge,
                  linkedAddresses: result.linkedAddresses || [],
                  skipTrace: { ...(lead.skipTrace || {}), relatives: result.relatives || [], familyTracedAt: new Date().toISOString() },
                };
                await upsertLead(next);
                try {
                  await saveLeadRemote(businessId, lead.id, next);
                } catch {
                  /* local copy is enough */
                }
                setStatus(
                  result.hit
                    ? `Found ${result.relatives?.length || 0} relatives.`
                    : 'No family match. You were not charged.',
                );
                if (activeListId) await openList(activeListId);
              } catch (e) {
                setStatus(String(e));
              }
            })();
          },
        },
      ],
    );
  };

  const callNumber = (phone: string) => {
    const digits = phone.replace(/[^\d+]/g, '');
    void Linking.openURL(`tel:${digits}`);
  };

  const openText = (lead: Lead, phone: string, name?: string) => {
    const tpl = templates[0];
    setTextPhone(phone);
    setTextBody(mergeTemplate(tpl?.body || 'Hi {{firstName}}, about {{address}}…', lead, name));
    setTextOpen(true);
  };

  const sendText = async () => {
    if (!textPhone || !textBody.trim()) return;
    await sendSmsNative(textPhone, textBody.trim());
    setTextOpen(false);
    setStatus('Text opened / sent.');
  };

  const dispose = async (outcome: string) => {
    if (!current) return;
    if (outcome === 'callback' && !callbackAt) {
      Alert.alert('Pick a callback time', 'Enter a date and time like 2026-12-26 15:00');
      return;
    }
    try {
      const saved = await saveLeadDisposition(businessId, current.id, {
        outcome,
        note,
        callbackAt: outcome === 'callback' ? callbackAt : undefined,
        phone: current.phone,
      });
      await upsertLead({ ...current, ...(saved.lead || {}), lastOutcome: outcome });
    } catch {
      await upsertLead({
        ...current,
        lastOutcome: outcome,
        pipelineStage: outcome === 'hot' ? 'Negotiating' : outcome === 'dnc' || outcome === 'wrong_number' ? 'Dead' : 'Contacted',
        optedOut: outcome === 'dnc' ? true : current.optedOut,
        callbackAt: outcome === 'callback' ? callbackAt : current.callbackAt,
        notes: note ? `${current.notes || ''}\n${note}` : current.notes,
      });
    }
    setNote('');
    setCallbackAt('');
    setQueueIndex((i) => i + 1);
  };

  const exportActive = async () => {
    if (!activeListId) return;
    try {
      const data = await exportLeadList(businessId, activeListId);
      await Share.share({ message: data.csv || '' });
    } catch (e) {
      setStatus(String(e));
    }
  };

  return (
    <View style={styles.screen}>
      <View style={styles.pills}>
        {([
          ['lists', 'Upload & Lists'],
          ['queue', 'Call Queue'],
          ['pipeline', 'Callbacks & Pipeline'],
        ] as const).map(([id, label]) => (
          <Pressable key={id} style={[styles.pill, pane === id && styles.pillOn]} onPress={() => setPane(id)}>
            <Text style={[styles.pillText, pane === id && styles.pillTextOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {pane === 'lists' ? (
        <ScrollView contentContainerStyle={styles.wrap}>
          <Text style={styles.heading}>Skip Trace & Call</Text>
          <Text style={styles.sub}>Upload a CSV, map the columns, skip trace, then call.</Text>
          {spend ? <Text style={styles.meta}>{spend}</Text> : null}
          {status ? <Text style={styles.status}>{status}</Text> : null}
          <Pressable style={styles.primary} onPress={() => void pickFile()}>
            <Text style={styles.primaryText}>Upload CSV or Excel</Text>
          </Pressable>

          <Text style={styles.section}>My lists</Text>
          {lists.length === 0 ? <Text style={styles.meta}>No lists yet. Upload a spreadsheet to start.</Text> : null}
          {lists.map((list) => (
            <Pressable key={list.id} style={[styles.card, activeListId === list.id && styles.cardOn]} onPress={() => void openList(list.id)}>
              <Text style={styles.cardTitle}>{list.name}</Text>
              <Text style={styles.meta}>
                {list.stats?.total ?? list.leadCount ?? 0} leads · traced {list.stats?.traced ?? 0} · called {list.stats?.called ?? 0} · hot{' '}
                {list.stats?.hot ?? 0} · DNC {list.stats?.dnc ?? 0}
              </Text>
            </Pressable>
          ))}

          {activeListId ? (
            <View style={styles.rowWrap}>
              {['all', 'New', 'Contacted', 'Negotiating', 'Dead'].map((stage) => (
                <Pressable key={stage} style={[styles.chip, stageFilter === stage && styles.chipOn]} onPress={() => setStageFilter(stage)}>
                  <Text style={styles.chipText}>{stage}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {activeListId ? (
            <>
              <Pressable style={styles.primary} onPress={() => void runSkipTrace(visibleLeads)}>
                <Text style={styles.primaryText}>Skip trace this list ($0.02)</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={() => setPane('queue')}>
                <Text style={styles.secondaryText}>Start call session</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={() => void exportActive()}>
                <Text style={styles.secondaryText}>Export CSV</Text>
              </Pressable>
              <Text style={styles.section}>Leads in this list</Text>
              {visibleLeads.slice(0, 40).map((lead) => (
                <View key={lead.id} style={styles.card}>
                  <Text style={styles.cardTitle}>{lead.name || 'Owner'}</Text>
                  <Text style={styles.meta}>{lead.propertyAddress || lead.address}</Text>
                  <Text style={styles.meta}>
                    {lead.skipTrace?.tracedAt ? 'Traced' : 'Not traced'} · {lead.pipelineStage || 'New'}
                    {lead.deceased ? ' · deceased' : ''}
                  </Text>
                  <View style={styles.rowWrap}>
                    <Pressable style={styles.chip} onPress={() => void runSkipTrace([lead])}>
                      <Text style={styles.chipText}>Skip trace</Text>
                    </Pressable>
                    <Pressable style={styles.chip} onPress={() => findFamily(lead)}>
                      <Text style={styles.chipText}>Find Family $0.30</Text>
                    </Pressable>
                  </View>
                  {(lead.relatives || lead.skipTrace?.relatives || []).map((rel, idx) => (
                    <View key={`${lead.id}-rel-${idx}`} style={styles.rel}>
                      <Text style={styles.cardTitle}>
                        {relativeName(rel)} {rel.age ? `· ${rel.age}` : ''} {rel.relation ? `· ${rel.relation}` : ''}
                      </Text>
                      {(rel.phones || []).map((p) => (
                        <View key={p.number || p.phone} style={styles.rowWrap}>
                          <Text style={styles.meta}>
                            {formatPhoneDisplay(p.phone || p.number || '')} · {p.type || 'phone'}
                            {p.dnc ? ' · DNC' : ''}
                          </Text>
                          <Pressable style={styles.chip} onPress={() => callNumber(p.phone || p.number || '')}>
                            <Text style={styles.chipText}>Call</Text>
                          </Pressable>
                          <Pressable style={styles.chip} onPress={() => openText(lead, p.phone || p.number || '', relativeName(rel))}>
                            <Text style={styles.chipText}>Text</Text>
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              ))}
            </>
          ) : null}
        </ScrollView>
      ) : null}

      {pane === 'queue' ? (
        <ScrollView contentContainerStyle={styles.wrap}>
          <Text style={styles.heading}>Call Queue</Text>
          {!current ? (
            <Text style={styles.sub}>Pick a list, skip trace if needed, then start a call session. One homeowner at a time.</Text>
          ) : (
            <View style={styles.card}>
              <Text style={styles.meta}>
                {Math.min(queueIndex + 1, queue.length)} / {queue.length}
              </Text>
              <Text style={styles.cardTitle}>{current.propertyAddress || current.address}</Text>
              <Text style={styles.owner}>{current.name || 'Owner unknown'}</Text>
              {current.deceased ? <Text style={styles.warn}>Owner marked deceased. Try Find Family.</Text> : null}
              {phonesFor(current).map((p) => (
                <View key={p.phone || p.number} style={styles.phoneRow}>
                  <Text style={styles.phone}>
                    {formatPhoneDisplay(p.phone || p.number || '')} · {p.type || 'phone'}
                    {p.dnc ? ' · DNC' : ''}
                  </Text>
                  <Pressable style={styles.smallBtn} onPress={() => callNumber(p.phone || p.number || '')}>
                    <Text style={styles.smallBtnText}>Call</Text>
                  </Pressable>
                  <Pressable style={styles.smallBtn} onPress={() => openText(current, p.phone || p.number || '')}>
                    <Text style={styles.smallBtnText}>Text</Text>
                  </Pressable>
                </View>
              ))}
              {(current.relatives || current.skipTrace?.relatives || []).map((rel, idx) => (
                <View key={`q-rel-${idx}`} style={styles.rel}>
                  <Text style={styles.cardTitle}>{relativeName(rel)}</Text>
                  {(rel.phones || []).map((p) => (
                    <View key={p.number || p.phone} style={styles.phoneRow}>
                      <Text style={styles.meta}>
                        {formatPhoneDisplay(p.phone || p.number || '')}
                        {p.dnc ? ' · DNC' : ''} · {p.type || ''}
                      </Text>
                      <Pressable style={styles.smallBtn} onPress={() => callNumber(p.phone || p.number || '')}>
                        <Text style={styles.smallBtnText}>Call</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
              ))}
              <Pressable style={styles.secondary} onPress={() => findFamily(current)}>
                <Text style={styles.secondaryText}>Find Family $0.30/hit (free if no match)</Text>
              </Pressable>
              <TextInput style={styles.input} placeholder="Notes" placeholderTextColor={MUTED} value={note} onChangeText={setNote} />
              <TextInput
                style={styles.input}
                placeholder="Callback time (YYYY-MM-DD HH:MM)"
                placeholderTextColor={MUTED}
                value={callbackAt}
                onChangeText={setCallbackAt}
              />
              {OUTCOMES.map((outcome) => (
                <Pressable key={outcome.id} style={styles.outcome} onPress={() => void dispose(outcome.id)}>
                  <Text style={styles.outcomeText}>{outcome.label}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </ScrollView>
      ) : null}

      {pane === 'pipeline' ? (
        <ScrollView contentContainerStyle={styles.wrap}>
          <Text style={styles.heading}>Callbacks & Pipeline</Text>
          <Text style={styles.section}>Upcoming callbacks</Text>
          {callbacks.length === 0 ? <Text style={styles.meta}>No callbacks scheduled.</Text> : null}
          {callbacks.map((lead) => (
            <Pressable key={lead.id} style={styles.card} onPress={() => setDealLead(lead)}>
              <Text style={styles.cardTitle}>{lead.name || lead.propertyAddress}</Text>
              <Text style={styles.meta}>{lead.callbackAt}</Text>
            </Pressable>
          ))}
          <Text style={styles.section}>Hot / interested</Text>
          {hot.map((lead) => (
            <Pressable
              key={lead.id}
              style={styles.card}
              onPress={() => {
                setDealLead(lead);
                setAskingPrice(lead.sellerDeal?.askingPrice || '');
              }}
            >
              <Text style={styles.cardTitle}>{lead.name || 'Seller'}</Text>
              <Text style={styles.meta}>{lead.propertyAddress}</Text>
            </Pressable>
          ))}
          <Text style={styles.section}>SMS templates</Text>
          {templates.map((tpl) => (
            <View key={tpl.id} style={styles.card}>
              <Text style={styles.cardTitle}>{tpl.label}</Text>
              <TextInput
                style={styles.input}
                multiline
                value={tpl.body}
                onChangeText={(body) => setTemplates((prev) => prev.map((row) => (row.id === tpl.id ? { ...row, body } : row)))}
              />
            </View>
          ))}
          <Pressable
            style={styles.primary}
            onPress={() => {
              void saveTemplates(templates);
              setStatus('Templates saved.');
            }}
          >
            <Text style={styles.primaryText}>Save templates</Text>
          </Pressable>
        </ScrollView>
      ) : null}

      <Modal visible={mapOpen} animationType="slide" onRequestClose={() => setMapOpen(false)}>
        <ScrollView style={styles.modal} contentContainerStyle={styles.wrap}>
          <Text style={styles.heading}>Map columns</Text>
          <TextInput style={styles.input} value={listName} onChangeText={setListName} placeholder="List name" placeholderTextColor={MUTED} />
          {FIELDS.map((field) => (
            <View key={field} style={styles.mapRow}>
              <Text style={styles.mapLabel}>{field}</Text>
              <ScrollView horizontal>
                {headers.map((header) => (
                  <Pressable
                    key={`${field}-${header}`}
                    style={[styles.chip, mapping[field] === header && styles.chipOn]}
                    onPress={() => setMapping((prev) => ({ ...prev, [field]: header }))}
                  >
                    <Text style={styles.chipText}>{header}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ))}
          <Pressable style={styles.primary} onPress={() => void confirmImport()}>
            <Text style={styles.primaryText}>Save list</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setMapOpen(false)}>
            <Text style={styles.secondaryText}>Cancel</Text>
          </Pressable>
        </ScrollView>
      </Modal>

      <Modal visible={textOpen} animationType="slide" onRequestClose={() => setTextOpen(false)}>
        <View style={styles.modal}>
          <Text style={styles.heading}>Text {formatPhoneDisplay(textPhone)}</Text>
          <ScrollView horizontal style={{ marginVertical: 10 }}>
            {templates.map((tpl) => (
              <Pressable
                key={tpl.id}
                style={styles.chip}
                onPress={() => current && setTextBody(mergeTemplate(tpl.body, current))}
              >
                <Text style={styles.chipText}>{tpl.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
          <TextInput style={[styles.input, { minHeight: 140 }]} multiline value={textBody} onChangeText={setTextBody} />
          <Pressable style={styles.primary} onPress={() => void sendText()}>
            <Text style={styles.primaryText}>Send text</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setTextOpen(false)}>
            <Text style={styles.secondaryText}>Cancel</Text>
          </Pressable>
        </View>
      </Modal>

      <Modal visible={Boolean(dealLead)} animationType="slide" onRequestClose={() => setDealLead(null)}>
        <ScrollView style={styles.modal} contentContainerStyle={styles.wrap}>
          <Text style={styles.heading}>{dealLead?.name || 'Deal'}</Text>
          <Text style={styles.meta}>{dealLead?.propertyAddress}</Text>
          <TextInput style={styles.input} placeholder="Asking price" placeholderTextColor={MUTED} value={askingPrice} onChangeText={setAskingPrice} />
          {(dealLead?.timeline || []).map((row, idx) => (
            <Text key={`${row.at}-${idx}`} style={styles.meta}>
              {row.at} · {row.outcome || row.type} {row.note || ''}
            </Text>
          ))}
          <Pressable
            style={styles.primary}
            onPress={() => {
              if (!dealLead) return;
              void upsertLead({ ...dealLead, sellerDeal: { ...(dealLead.sellerDeal || {}), askingPrice } });
              setDealLead(null);
            }}
          >
            <Text style={styles.primaryText}>Save deal</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setDealLead(null)}>
            <Text style={styles.secondaryText}>Close</Text>
          </Pressable>
        </ScrollView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: INK },
  pills: { flexDirection: 'row', gap: 8, padding: 12, paddingBottom: 0 },
  pill: { flex: 1, borderRadius: 12, borderWidth: 1, borderColor: LINE, paddingVertical: 10, alignItems: 'center' },
  pillOn: { backgroundColor: AMBER, borderColor: AMBER },
  pillText: { color: TEXT, fontWeight: '700', fontSize: 11, textAlign: 'center' },
  pillTextOn: { color: INK },
  wrap: { padding: 16, paddingBottom: 48 },
  heading: { color: '#fff', fontSize: 26, fontWeight: '800' },
  sub: { marginTop: 8, color: MUTED, lineHeight: 21 },
  meta: { marginTop: 6, color: MUTED, lineHeight: 20 },
  status: { marginTop: 8, color: GOLD },
  section: { marginTop: 20, marginBottom: 8, color: '#fff', fontWeight: '800', fontSize: 18 },
  primary: { marginTop: 14, backgroundColor: AMBER, borderRadius: 14, paddingVertical: 15, alignItems: 'center' },
  primaryText: { color: INK, fontWeight: '800', fontSize: 16 },
  secondary: { marginTop: 10, borderRadius: 14, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: LINE },
  secondaryText: { color: TEXT, fontWeight: '700' },
  card: { backgroundColor: CARD, borderRadius: 16, padding: 14, marginTop: 10, borderWidth: 1, borderColor: LINE },
  cardOn: { borderColor: AMBER },
  cardTitle: { color: '#fff', fontWeight: '800', fontSize: 16 },
  owner: { color: GOLD, marginTop: 6, fontSize: 18, fontWeight: '700' },
  warn: { color: DANGER, marginTop: 6 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: { borderWidth: 1, borderColor: LINE, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, marginRight: 6 },
  chipOn: { backgroundColor: AMBER, borderColor: AMBER },
  chipText: { color: TEXT, fontWeight: '700', fontSize: 12 },
  rel: { marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#1e293b' },
  phoneRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  phone: { flex: 1, color: TEXT },
  smallBtn: { backgroundColor: AMBER, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  smallBtnText: { color: INK, fontWeight: '800' },
  input: { marginTop: 10, borderWidth: 1, borderColor: LINE, borderRadius: 12, padding: 12, color: '#fff' },
  outcome: { marginTop: 8, backgroundColor: '#1e293b', borderRadius: 12, padding: 14, alignItems: 'center' },
  outcomeText: { color: '#fff', fontWeight: '800' },
  modal: { flex: 1, backgroundColor: INK, padding: 16, paddingTop: 48 },
  mapRow: { marginTop: 12 },
  mapLabel: { color: GOLD, fontWeight: '800', marginBottom: 6, textTransform: 'capitalize' },
});
