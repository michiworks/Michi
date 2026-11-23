import { usePrefs } from '../../../../state/prefs';
import { Switch } from '../../../ui/controls';
import { SettingsRow } from './SettingsSection';

/**
 * Settings › <name> › Pages › Recommendations on Home: Pages recommendations,
 * or the custom Home page, beside Home's composer. It was Appearance › Home;
 * the recommendations are what Pages upkeep writes.
 */
export function HomeRecommendationsRow() {
  const { prefs, setPref } = usePrefs();
  return (
    <SettingsRow label="Recommendations on Home"
      description="Pages recommendations, or your custom Home page, with the composer. Off shows only the composer."
      control={<Switch on={prefs.homeRecommendations} aria-label="Pages recommendations on Home" onChange={(value) => setPref('homeRecommendations', value)} />} />
  );
}
