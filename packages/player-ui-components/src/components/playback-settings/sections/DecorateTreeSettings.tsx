import React, { useCallback, useEffect, useState } from 'react';
import {
    Alert,
    Button,
    Chip,
    CircularProgress,
    FormControl,
    FormControlLabel,
    InputLabel,
    MenuItem,
    Select,
    Stack,
    Switch,
    TextField,
    Typography,
} from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { Box } from '../../box/Box';
import { useFrameServerUrl } from '../../../hooks/useFrameServerUrl';

export const DECORATE_TREE_SETTINGS_SECTION_KEY = 'decorateTree';

interface DecorateConfig {
    enabled: boolean;
    model: string;
    fps: number;
    idleMinutes: number;
    maxDecorations: number;
}

interface DecorateStatus {
    phase: 'off' | 'lit' | 'resting';
    decorations: unknown[];
    message: string;
    config: DecorateConfig;
}

interface Target {
    model: string;
    width?: number;
    height?: number;
}

const POLL_MS = 3000;
const PHASE_TEXT: Record<DecorateStatus['phase'], string> = {
    off: 'Off',
    lit: 'Live',
    resting: 'Idle',
};
const PHASE_COLOR: Record<DecorateStatus['phase'], 'default' | 'success' | 'warning'> = {
    off: 'default',
    lit: 'success',
    resting: 'warning',
};

/**
 * Settings for Decorate the Tree, the game built into the player. Visitors play it at `/decorate/` on the
 * player; here the owner switches it on and picks the grid model it paints.
 * State comes from `GET /api/ezp/decorate`; changes go through `PUT /api/ezp/decorate/config`.
 */
export const DecorateTreeSettings: React.FC = () => {
    const { url } = useFrameServerUrl();
    const [status, setStatus] = useState<DecorateStatus | null>(null);
    const [draft, setDraft] = useState<DecorateConfig | null>(null);
    const [targets, setTargets] = useState<Target[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [note, setNote] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        if (!url) return;
        try {
            const res = await fetch(`${url}/api/ezp/decorate`, { cache: 'no-store' });
            if (!res.ok) return;
            const s = (await res.json()) as DecorateStatus;
            setStatus(s);
            setDraft((d) => d ?? s.config); // the form keeps what is being typed
        } catch {
            /* the player is away; the next poll will say so */
        }
    }, [url]);

    useEffect(() => {
        void refresh();
        const t = setInterval(() => void refresh(), POLL_MS);
        return () => clearInterval(t);
    }, [refresh]);

    useEffect(() => {
        if (!url) return;
        void (async () => {
            try {
                const res = await fetch(`${url}/api/ezp/overlays/targets`);
                const body = (await res.json()) as { targets?: Target[] };
                const grids = (body.targets ?? [])
                    .filter((t) => (t.width ?? 0) >= 3 && (t.height ?? 0) >= 5)
                    .sort((a, b) => a.model.localeCompare(b.model, undefined, { sensitivity: 'base' }));
                setTargets(grids);
            } catch {
                /* the model list stays empty until the player answers */
            }
        })();
    }, [url]);

    const put = useCallback(
        async (patch: Partial<DecorateConfig>, done?: string) => {
            if (!url) return;
            setBusy(true);
            setError(null);
            setNote(null);
            try {
                const res = await fetch(`${url}/api/ezp/decorate/config`, {
                    method: 'PUT',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(patch),
                });
                if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
                const s = (await res.json()) as DecorateStatus;
                setStatus(s);
                setDraft(s.config);
                if (done) setNote(done);
            } catch (err) {
                setError((err as Error).message);
            } finally {
                setBusy(false);
            }
        },
        [url],
    );

    const clearTree = useCallback(async () => {
        if (!url) return;
        setBusy(true);
        try {
            await fetch(`${url}/api/ezp/decorate/event`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ type: 'clear' }),
            });
            await refresh();
            setNote('The tree is clear.');
        } finally {
            setBusy(false);
        }
    }, [url, refresh]);

    const openPage = () => {
        const page = `${url}/decorate/`;
        // In the desktop app the page opens in a window of the player's own Chromium, not the system browser.
        const openAppWindow = typeof window !== 'undefined' ? window.electronAPI?.openAppWindow : undefined;
        if (openAppWindow) void openAppWindow(page).catch(() => window.open(page, '_blank', 'noopener,noreferrer'));
        else window.open(page, '_blank', 'noopener,noreferrer');
    };

    if (!status || !draft) {
        return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 2 }}>
                <CircularProgress size={20} />
                <Typography>Reading Decorate the Tree…</Typography>
            </Box>
        );
    }

    const set = <K extends keyof DecorateConfig>(k: K, v: DecorateConfig[K]) => setDraft({ ...draft, [k]: v });
    const modelKnown = draft.model === '' || targets.some((t) => t.model === draft.model);

    const count = status.decorations.length;

    return (
        <Box sx={{ p: 2, maxWidth: 560 }}>
            <Stack spacing={1.5}>
                <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between">
                    <FormControlLabel
                        sx={{ m: 0 }}
                        control={
                            <Switch
                                checked={draft.enabled}
                                disabled={busy || (!draft.enabled && draft.model === '')}
                                onChange={(e) => void put({ enabled: e.target.checked })}
                            />
                        }
                        label={draft.enabled ? 'Game is on' : 'Game is off'}
                    />
                    <Stack direction="row" spacing={0.5}>
                        <Chip size="small" color={PHASE_COLOR[status.phase]} label={PHASE_TEXT[status.phase]} />
                        <Chip size="small" variant="outlined" label={`${count} decoration${count === 1 ? '' : 's'}`} />
                    </Stack>
                </Stack>
                {!draft.enabled && draft.model === '' && (
                    <Typography variant="caption" color="text.secondary">
                        Choose a model and save before turning the game on.
                    </Typography>
                )}

                <FormControl fullWidth size="small">
                    <InputLabel id="decorate-model-label">Model to light up</InputLabel>
                    <Select
                        labelId="decorate-model-label"
                        label="Model to light up"
                        value={draft.model}
                        onChange={(e) => set('model', e.target.value)}
                    >
                        <MenuItem value="">
                            <em>None</em>
                        </MenuItem>
                        {!modelKnown && <MenuItem value={draft.model}>{draft.model} (not found)</MenuItem>}
                        {targets.map((t) => (
                            <MenuItem key={t.model} value={t.model}>
                                {t.model} ({t.width} × {t.height})
                            </MenuItem>
                        ))}
                    </Select>
                </FormControl>

                <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' } }}>
                    <TextField
                        size="small"
                        type="number"
                        label="Frame rate (fps)"
                        value={draft.fps}
                        inputProps={{ min: 5, max: 30 }}
                        onChange={(e) => set('fps', Number(e.target.value))}
                    />
                    <TextField
                        size="small"
                        type="number"
                        label="Idle time (min)"
                        value={draft.idleMinutes}
                        inputProps={{ min: 0, max: 240 }}
                        onChange={(e) => set('idleMinutes', Number(e.target.value))}
                    />
                    <TextField
                        size="small"
                        type="number"
                        label="Max decorations"
                        value={draft.maxDecorations}
                        inputProps={{ min: 5, max: 100 }}
                        onChange={(e) => set('maxDecorations', Number(e.target.value))}
                    />
                </Box>
                <Typography variant="caption" color="text.secondary">
                    Idle time: the show takes the display back after this long with no activity (0 keeps the tree lit).
                </Typography>

                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                    <Button size="small" variant="contained" disabled={busy} onClick={() => void put(draft, 'Saved.')}>
                        Save
                    </Button>
                    <Button size="small" variant="outlined" startIcon={<OpenInNewIcon />} onClick={openPage}>
                        Open visitor page
                    </Button>
                    <Button
                        size="small"
                        variant="outlined"
                        color="warning"
                        disabled={busy}
                        onClick={() => void clearTree()}
                    >
                        Clear tree
                    </Button>
                </Stack>

                {status.message && <Alert severity="info">{status.message}</Alert>}
                {note && <Alert severity="success">{note}</Alert>}
                {error && <Alert severity="error">{error}</Alert>}
            </Stack>
        </Box>
    );
};
