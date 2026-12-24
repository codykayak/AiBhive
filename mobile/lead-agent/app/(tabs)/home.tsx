import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AMBER, CARD, GOLD, INK, LINE, MUTED, TEXT } from '../../lib/brand';
import { useApp } from '../../lib/context';

const CARDS = [
  {
    href: '/(tabs)/autosms' as const,
    kicker: 'Text homeowners',
    title: 'Auto SMS',
    body: 'Start or pause paced texts, see today’s progress, and handle hot replies. Your messages stay private.',
  },
  {
    href: '/(tabs)/skiptrace' as const,
    kicker: 'Find numbers & call',
    title: 'Skip Trace & Call',
    body: 'Upload a list, skip trace for 2¢, find family when needed, then call one homeowner at a time.',
  },
  {
    href: '/(tabs)/settings' as const,
    kicker: 'Permissions & setup',
    title: 'Settings',
    body: 'SMS access, RCS notification access, pacing, auto-reply rules, and diagnostics live here.',
  },
];

export default function HomeScreen() {
  const router = useRouter();
  const { setActive } = useApp();

  useEffect(() => {
    void setActive('macrorei');
  }, [setActive]);

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.home}>
      <Text style={styles.kicker}>AiBhive</Text>
      <Text style={styles.heading}>What do you want to do?</Text>
      <Text style={styles.sub}>Three simple tools. Technical details stay in Settings.</Text>
      {CARDS.map((card) => (
        <Pressable
          key={card.title}
          style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
          onPress={() => router.push(card.href)}
        >
          <Text style={styles.cardKicker}>{card.kicker}</Text>
          <Text style={styles.cardTitle}>{card.title}</Text>
          <Text style={styles.cardBody}>{card.body}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, backgroundColor: INK },
  home: { padding: 22, paddingBottom: 40 },
  kicker: { color: GOLD, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', fontSize: 12 },
  heading: { marginTop: 8, fontSize: 30, fontWeight: '800', color: '#fff', letterSpacing: -0.6 },
  sub: { marginTop: 8, marginBottom: 18, color: MUTED, lineHeight: 22, fontSize: 15 },
  card: {
    backgroundColor: CARD,
    borderRadius: 20,
    padding: 20,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: LINE,
    minHeight: 132,
  },
  cardPressed: { opacity: 0.9, borderColor: AMBER },
  cardKicker: { color: AMBER, fontWeight: '800', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6 },
  cardTitle: { marginTop: 8, color: '#fff', fontSize: 24, fontWeight: '800' },
  cardBody: { marginTop: 8, color: TEXT, lineHeight: 21, fontSize: 15 },
});
