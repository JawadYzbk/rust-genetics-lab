import React from 'react';
import { Box, Paper, Stack, Typography } from '@mui/material';
import {
  BIOFUEL_SECONDS_PER_DUNG,
  GENE_LEVELS,
  GeneLevel,
  LEVEL_LABEL,
  LIVESTOCK_BASE as B,
  LivestockGene,
  geneMultiplier
} from '../../domain/livestock/livestockGenes.ts';
import { formatDuration } from '../../domain/livestock/stats.ts';
import { LEVEL_COLOR } from './LivestockGeneBadges.tsx';

const panelSx = { backgroundColor: 'var(--gl-panel-bg)', borderColor: 'var(--gl-border)', borderRadius: '6px' };

const round1 = (value: number) => String(Math.round(value * 10) / 10);
const m = (gene: LivestockGene, level: GeneLevel) => geneMultiplier(gene, level);
const fleecesPerHour = (level: GeneLevel) => 3600 / (B.gatherCooldownSeconds / m('Y', level));
const milk = (level: GeneLevel) => Math.max(1, Math.round(B.milkPerGather * m('Y', level)));
const dungPerHour = (level: GeneLevel) => 3600 / (B.dungIntervalSeconds / m('D', level));

/** Gene effects at Bad / Ok / Good, from the same values the animal stats use. */
const GENE_ROWS: Array<{ gene: LivestockGene; label: string; value: (level: GeneLevel) => string }> = [
  { gene: 'Y', label: 'Milk per milking', value: (l) => String(milk(l)) },
  { gene: 'Y', label: 'Milk per hour', value: (l) => round1(milk(l) * fleecesPerHour(l)) },
  { gene: 'Y', label: 'Wool per fleece', value: (l) => String(Math.floor(B.woolPerFleece * m('Y', l) + 1e-9)) },
  { gene: 'Y', label: 'Wool per hour', value: (l) => round1(Math.floor(B.woolPerFleece * m('Y', l) + 1e-9) * fleecesPerHour(l)) },
  { gene: 'Y', label: 'Milking / fleece regrow', value: (l) => formatDuration(B.gatherCooldownSeconds / m('Y', l)) },
  { gene: 'F', label: 'Male breeding cooldown', value: (l) => formatDuration(B.maleBreedingCooldownSeconds / m('F', l)) },
  { gene: 'F', label: 'Female cooldown after birth', value: (l) => formatDuration(B.femaleCooldownAfterBirthSeconds / m('F', l)) },
  { gene: 'F', label: 'Twins chance', value: (l) => (l === 'high' ? `${B.goodFertilityTwinChance * 100}%` : '0%') },
  { gene: 'H', label: 'Food lasts (full to empty)', value: (l) => formatDuration(B.foodSeconds * m('H', l)) },
  { gene: 'H', label: 'Water lasts (full to empty)', value: (l) => formatDuration(B.waterSeconds * m('H', l)) },
  { gene: 'H', label: 'Pen floor for full room', value: (l) => `${round1(B.penFloorM2 / m('H', l))} m²` },
  { gene: 'H', label: 'Pen floor that must be grass', value: (l) => `${Math.round((B.penGrassShare / m('H', l)) * 100)}%` },
  { gene: 'H', label: 'Pen floor the sun must reach', value: (l) => `${Math.round((B.penSunShare / m('H', l)) * 100)}%` },
  { gene: 'D', label: 'Dung interval (adults)', value: (l) => formatDuration(B.dungIntervalSeconds / m('D', l)) }
];

const TRUST_LADDER: Array<{ seconds: number; name: string; effect: string }> = [
  { seconds: 30, name: 'Neutral', effect: 'Adult males and mothers stop threatening you.' },
  { seconds: 300, name: 'Trusted', effect: 'You can lead it, and it stays calm when milked or sheared.' },
  { seconds: 900, name: 'Bonded', effect: 'Adults defend you when you are attacked. Owner only.' }
];

/** The livestock rules in one place: taming, trust, gene values, inbreeding and dung. */
export const LivestockRulesPanel: React.FC = () => {
  const goodDungAdults = Math.ceil(3600 / BIOFUEL_SECONDS_PER_DUNG / dungPerHour('high') - 1e-9);
  return (
    <Stack spacing={1.5}>
      <Section title="Owning an animal">
        An animal becomes <b>yours</b> when you buy it, when it eats from your trough, or when it is born to one of yours. Only
        owned animals grow up, breed, drop dung, give milk and regrow wool. A calf or lamb grows up in about <b>1 hour</b>,
        and adults never die of old age.
      </Section>

      <Section title="Trust (time spent within 20 m, per player)">
        <Box sx={{ display: 'grid', gridTemplateColumns: 'auto auto 1fr', columnGap: 1.5, rowGap: 0.5, mt: 0.5 }}>
          {TRUST_LADDER.map((step) => (
            <React.Fragment key={step.name}>
              <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 800, textAlign: 'right' }}>
                {formatDuration(step.seconds)}
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 800, color: 'var(--gl-text-primary)' }}>
                {step.name}
              </Typography>
              <Typography variant="body2" sx={{ color: 'var(--gl-text-secondary)' }}>
                {step.effect}
              </Typography>
            </React.Fragment>
          ))}
        </Box>
        <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'var(--gl-text-muted)' }}>
          Trust does not fade, and your own animals always have at least 5 minutes of it. Hitting an animal costs 1 minute of
          trust (30 s with the rest of its herd), and for 45 s after you hurt it, it ignores your trust.
        </Typography>
      </Section>

      <Section title="Gene effects">
        <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) repeat(3, auto)', columnGap: 1.5, rowGap: 0.5, alignItems: 'center' }}>
          <Box />
          <Box />
          {GENE_LEVELS.map((level) => (
            <Typography key={level} variant="caption" sx={{ fontWeight: 800, textAlign: 'right', color: LEVEL_COLOR[level] }}>
              {LEVEL_LABEL[level]}
            </Typography>
          ))}
          {GENE_ROWS.map((row) => (
            <React.Fragment key={row.label}>
              <Typography variant="caption" sx={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--gl-text-muted)' }}>
                {row.gene}
              </Typography>
              <Typography variant="body2" sx={{ color: 'var(--gl-text-secondary)' }}>
                {row.label}
              </Typography>
              {GENE_LEVELS.map((level) => (
                <Typography key={level} variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 700, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {row.value(level)}
                </Typography>
              ))}
            </React.Fragment>
          ))}
        </Box>
      </Section>

      <Section title="Inbreeding">
        An inbred animal&apos;s genes act weaker: <b>Good works as Ok, and Ok falls halfway to Bad</b>. An inbred Good sheep
        gives {Math.floor(B.woolPerFleece * geneMultiplier('Y', 'high', true))} wool instead of{' '}
        {Math.floor(B.woolPerFleece * m('Y', 'high'))}, and an inbred Ok animal drops dung every{' '}
        {formatDuration(B.dungIntervalSeconds / geneMultiplier('D', 'mid', true))}. It still passes its Good copies on.
      </Section>

      <Section title="Potential">
        How happy an animal was while growing up. It fills in 10 minutes while the animal is happy, drains in 15 while it is
        not, and <b>locks in once grown</b>. What the animal sells for is multiplied by it. Only animals born to a mother have
        any: wild and bought ones stay at 0%.
      </Section>

      <Section title="Dung and biofuel">
        Adult cows, bulls and sheep drop dung; calves and lambs do not. Dung fuels the Biofuel Generator, which burns one every{' '}
        {BIOFUEL_SECONDS_PER_DUNG} s ({Math.round(3600 / BIOFUEL_SECONDS_PER_DUNG)} an hour). Dung stacks to 100, so a full
        3-slot load lasts 3 hours. About <b>{goodDungAdults}</b> Good-dung adults keep one generator running.
      </Section>

      <Section title="Selling">
        The animal must be grown, not pregnant, have some potential, and be led by you to the Livestock Vendor. He makes up to
        three offers; after you turn them all down he will not buy that animal for 15 minutes. Hidden copies count, so a hidden
        Bad gene lowers the offer.
      </Section>
    </Stack>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Paper variant="outlined" sx={{ ...panelSx, p: { xs: 1.5, sm: 2 } }}>
    <Typography variant="overline" sx={{ color: 'var(--gl-text-muted)', fontWeight: 900, display: 'block', lineHeight: 1.6 }}>
      {title}
    </Typography>
    <Typography component="div" variant="body2" sx={{ color: 'var(--gl-text-secondary)' }}>
      {children}
    </Typography>
  </Paper>
);
