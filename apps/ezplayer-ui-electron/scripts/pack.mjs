// Runs electron-builder for `pnpm build`. Never publishes.
// Windows signing is opt-in: the release workflow sets EZP_WIN_SIGN=1 after Azure login.
import builder from 'electron-builder';

const config = {};

if (process.platform === 'win32' && process.env.EZP_WIN_SIGN === '1') {
    // Azure Artifact Signing. None of these are secrets; auth comes from the Azure login.
    config.win = {
        azureSignOptions: {
            publisherName: 'EZRGB LLC',
            endpoint: 'https://eus.codesigning.azure.net/',
            codeSigningAccountName: 'ezrgbsigning',
            certificateProfileName: 'EZPlayerPublic',
        },
    };
    console.log('Windows code signing: enabled (ezrgbsigning / EZPlayerPublic)');
}

await builder.build({ publish: 'never', config });
