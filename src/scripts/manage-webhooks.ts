/**
 * Webhook Management Script
 * Utility to list, create, and delete Helius webhooks
 * 
 * Usage:
 *   npx ts-node src/scripts/manage-webhooks.ts list
 *   npx ts-node src/scripts/manage-webhooks.ts create
 *   npx ts-node src/scripts/manage-webhooks.ts ensure
 *   npx ts-node src/scripts/manage-webhooks.ts delete <webhookId>
 *   npx ts-node src/scripts/manage-webhooks.ts delete-all
 */

import { loadConfig } from '../infrastructure/config';
import { WebhookManager } from '../infrastructure/webhook';

async function main() {
    const args = process.argv.slice(2);
    const command = args[0];

    if (!command) {
        console.log('Usage:');
        console.log('  npx ts-node src/scripts/manage-webhooks.ts list');
        console.log('  npx ts-node src/scripts/manage-webhooks.ts create');
        console.log('  npx ts-node src/scripts/manage-webhooks.ts ensure');
        console.log('  npx ts-node src/scripts/manage-webhooks.ts delete <webhookId>');
        console.log('  npx ts-node src/scripts/manage-webhooks.ts delete-all');
        process.exit(1);
    }

    const config = loadConfig();

    if (!config.webhook.publicUrl) {
        console.error('❌ WEBHOOK_PUBLIC_URL is not configured in .env');
        console.log('   Set this to your public server URL to use webhooks');
        process.exit(1);
    }

    const manager = new WebhookManager({
        apiKey: config.heliusApiKey,
        webhookUrl: `${config.webhook.publicUrl}${config.webhook.path}`,
        webhookSecret: config.webhook.secret,
        accountAddresses: config.webhook.accountAddresses,
        transactionTypes: config.webhook.transactionTypes,
    });

    try {
        switch (command) {
            case 'list': {
                console.log('📋 Fetching webhooks...\n');
                const webhooks = await manager.getAllWebhooks();
                const detailedWebhooks = await Promise.all(
                    webhooks.map(async (wh) => {
                        try {
                            return await manager.getWebhook(wh.webhookId);
                        } catch {
                            return wh;
                        }
                    })
                );
                const unfiltered = detailedWebhooks.filter(wh => (wh.accountAddresses?.length ?? 0) === 0);
                
                if (detailedWebhooks.length === 0) {
                    console.log('No webhooks registered.');
                } else {
                    console.log(`Found ${detailedWebhooks.length} webhook(s):\n`);
                    for (const wh of detailedWebhooks) {
                        const hasAddressFilter = (wh.accountAddresses?.length ?? 0) > 0;
                        console.log(`  ID: ${wh.webhookId}`);
                        console.log(`  URL: ${wh.webhookUrl}`);
                        console.log(`  Type: ${wh.webhookType}`);
                        console.log(`  Transaction Types: ${wh.transactionTypes.join(', ')}`);
                        console.log(`  Addresses: ${wh.accountAddresses.length} monitored`);
                        if (!hasAddressFilter) {
                            console.log('  ⚠️  Unfiltered addresses: this can consume much higher Helius credits.');
                        }
                        console.log('  ---');
                    }

                    if (unfiltered.length > 0) {
                        console.log(`\n⚠️  ${unfiltered.length} webhook(s) are unfiltered by address.`);
                        console.log('    For lower credits, re-create using "ensure" so only configured addresses are monitored.');
                    }
                }
                break;
            }

            case 'create': {
                console.log('🔧 Ensuring filtered webhook...\n');
                console.log(`  URL: ${config.webhook.publicUrl}${config.webhook.path}`);
                console.log(`  Tx Types: ${config.webhook.transactionTypes.join(', ')}`);
                console.log(
                    `  Addresses: ${config.webhook.accountAddresses.length > 0
                        ? config.webhook.accountAddresses.join(', ')
                        : 'default Jupiter program'
                    }`
                );
                
                const registration = await manager.ensureWebhookRegistered();
                
                console.log('\n✅ Webhook ensured successfully!');
                console.log(`  ID: ${registration.webhookId}`);
                break;
            }

            case 'ensure': {
                console.log('🔧 Ensuring filtered webhook...\n');
                const registration = await manager.ensureWebhookRegistered();
                console.log('\n✅ Webhook ensured successfully!');
                console.log(`  ID: ${registration.webhookId}`);
                break;
            }

            case 'delete': {
                const webhookId = args[1];
                if (!webhookId) {
                    console.error('❌ Please provide a webhook ID');
                    console.log('   Usage: npx ts-node src/scripts/manage-webhooks.ts delete <webhookId>');
                    process.exit(1);
                }

                console.log(`🗑️  Deleting webhook ${webhookId}...`);
                await manager.deleteWebhook(webhookId);
                console.log('✅ Webhook deleted successfully!');
                break;
            }

            case 'delete-all': {
                console.log('🗑️  Deleting all webhooks...\n');
                await manager.deleteAllWebhooks();
                console.log('\n✅ All webhooks deleted!');
                break;
            }

            default:
                console.error(`❌ Unknown command: ${command}`);
                process.exit(1);
        }
    } catch (error) {
        console.error('❌ Error:', error instanceof Error ? error.message : error);
        process.exit(1);
    }
}

main();
