import React, { useCallback, useEffect, useState } from 'react';
import {
    Alert,
    Button,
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
    lit: 'Lit: the tree is on the matrix',
    resting: 'Resting: the show has the matrix',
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

    return (
        <Box sx={{ p: 2, maxWidth: 640 }}>
            <Stack spacing={2}>
                <Typography variant="body2" color="text.secondary">
                    Visitors hang ornaments on a tree from their phones and it lights up on the model you pick. They
                    play it at <b>http://&lt;this computer&gt;:3000/decorate/</b> on the home network.
                </Typography>

                <FormControlLabel
                    control={
                        <Switch
                            checked={draft.enabled}
                            disabled={busy || (!draft.enabled && draft.model === '')}
                            onChange={(e) => void put({ enabled: e.target.checked })}
                        />
                    }
                    label={draft.enabled ? 'On: visitors can decorate' : 'Off'}
                />
                {!draft.enabled && draft.model === '' && (
                    <Typography variant="caption" color="text.secondary">
                        Pick a model and save before switching it on.
                    </Typography>
                )}

                <FormControl fullWidth size="small">
                    <InputLabel id="decorate-model-label">Model</InputLabel>
                    <Select
                        labelId="decorate-model-label"
                        label="Model"
                        value={draft.model}
                        onChange={(e) => set('model', e.target.value)}
                    >
                        <MenuItem value="">
                            <em>None</em>
                        </MenuItem>
                        {!modelKnown && <MenuItem value={draft.model}>{draft.model} (not found)</MenuItem>}
                        {targets.map((t) => (
                            <MenuItem key={t.model} value={t.model}>
                                {t.model} ({t.width} x {t.height})
                            </MenuItem>
                        ))}
                    </Select>
                </FormControl>

                <Stack direction="row" spacing={2}>
                    <TextField
                        size="small"
                        type="number"
                        label="Frames per second"
                        value={draft.fps}
                        inputProps={{ min: 5, max: 30 }}
                        onChange={(e) => set('fps', Number(e.target.value))}
                    />
                    <TextField
                        size="small"
                        type="number"
                        label="Rest after (minutes)"
                        helperText="0 keeps it lit"
                        value={draft.idleMinutes}
                        inputProps={{ min: 0, max: 240 }}
                        onChange={(e) => set('idleMinutes', Number(e.target.value))}
                    />
                    <TextField
                        size="small"
                        type="number"
                        label="Most decorations"
                        value={draft.maxDecorations}
                        inputProps={{ min: 5, max: 100 }}
                        onChange={(e) => set('maxDecorations', Number(e.target.value))}
                    />
                </Stack>

                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                    <Button variant="contained" disabled={busy} onClick={() => void put(draft, 'Saved.')}>
                        Save
                    </Button>
                    <Button variant="outlined" startIcon={<OpenInNewIcon />} onClick={openPage}>
                        Open the visitor page
                    </Button>
                    <Button variant="outlined" color="warning" disabled={busy} onClick={() => void clearTree()}>
                        Clear the tree
                    </Button>
                </Stack>

                <Typography variant="body2">
                    Status: <b>{PHASE_TEXT[status.phase]}</b>
                    {' · '}
                    {status.decorations.length} decoration{status.decorations.length === 1 ? '' : 's'}
                </Typography>
                {status.message && <Alert severity="info">{status.message}</Alert>}
                {note && <Alert severity="success">{note}</Alert>}
                {error && <Alert severity="error">{error}</Alert>}
            </Stack>
        </Box>
    );
};
