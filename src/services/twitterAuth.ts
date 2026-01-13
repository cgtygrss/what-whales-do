import { TwitterApi } from 'twitter-api-v2';
import config from '../config';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as url from 'url';

const TOKEN_FILE = path.join(process.cwd(), '.twitter-tokens.json');

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/**
 * OAuth 2.0 Authentication Helper for Twitter API
 * Handles PKCE flow and token refresh
 */
export class TwitterOAuth2 {
  private client: TwitterApi;
  private tokens: StoredTokens | null = null;

  constructor() {
    this.client = new TwitterApi({
      clientId: config.twitterClientId,
      clientSecret: config.twitterClientSecret,
    });
    
    this.loadTokens();
  }

  /**
   * Load tokens from file
   */
  private loadTokens(): void {
    try {
      if (fs.existsSync(TOKEN_FILE)) {
        const data = fs.readFileSync(TOKEN_FILE, 'utf-8');
        this.tokens = JSON.parse(data);
        console.log('📂 Loaded saved Twitter tokens');
      }
    } catch (error) {
      console.log('⚠️ No saved tokens found, will need to authenticate');
    }
  }

  /**
   * Save tokens to file
   */
  private saveTokens(tokens: StoredTokens): void {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
    this.tokens = tokens;
    console.log('💾 Saved Twitter tokens');
  }

  /**
   * Check if we have valid tokens
   */
  hasValidTokens(): boolean {
    if (!this.tokens) return false;
    // Check if token is expired (with 5 minute buffer)
    return Date.now() < (this.tokens.expiresAt - 5 * 60 * 1000);
  }

  /**
   * Get authenticated client
   */
  async getClient(): Promise<TwitterApi> {
    // If we have valid tokens, use them
    if (this.tokens && this.hasValidTokens()) {
      return new TwitterApi(this.tokens.accessToken);
    }

    // If we have expired tokens with refresh token, try to refresh
    if (this.tokens?.refreshToken) {
      try {
        console.log('🔄 Refreshing Twitter token...');
        const { accessToken, refreshToken, expiresIn } = await this.client.refreshOAuth2Token(
          this.tokens.refreshToken
        );
        
        this.saveTokens({
          accessToken,
          refreshToken: refreshToken!,
          expiresAt: Date.now() + (expiresIn * 1000),
        });
        
        console.log('✅ Token refreshed successfully');
        return new TwitterApi(accessToken);
      } catch (error) {
        console.error('❌ Failed to refresh token, need to re-authenticate');
      }
    } 

    // No valid tokens, need to authenticate
    throw new Error('No valid Twitter tokens. Run the auth flow first with: npm run twitter-auth');
  }

  /**
   * Start OAuth 2.0 PKCE authentication flow
   */
  async authenticate(): Promise<void> {
    const callbackUrl = 'http://localhost:3000/callback';
    
    // Generate OAuth 2.0 auth link with PKCE
    const { url: authUrl, codeVerifier, state } = this.client.generateOAuth2AuthLink(
      callbackUrl,
      { scope: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'] }
    );

    // Start local server to handle callback
    return new Promise((resolve, reject) => {
      const server = http.createServer(async (req, res) => {
        const parsedUrl = url.parse(req.url!, true);
        
        if (parsedUrl.pathname === '/callback') {
          const code = parsedUrl.query.code as string;
          const returnedState = parsedUrl.query.state as string;

          if (returnedState !== state) {
            res.writeHead(400);
            res.end('State mismatch - possible CSRF attack');
            server.close();
            reject(new Error('State mismatch'));
            return;
          }

          try {
            // Exchange code for tokens
            const { accessToken, refreshToken, expiresIn } = await this.client.loginWithOAuth2({
              code,
              codeVerifier,
              redirectUri: callbackUrl,
            });

            this.saveTokens({
              accessToken,
              refreshToken: refreshToken!,
              expiresAt: Date.now() + (expiresIn * 1000),
            });

            console.log('✅ Authentication successful!');
            
            server.close();
            resolve();
          } catch (error) {
            res.writeHead(500);
            res.end('Authentication failed');
            server.close();
            reject(error);
          }
        }
      });

      server.listen(3000, () => {
        console.log('🌐 Callback server listening on http://localhost:3000');
      });

      // Timeout after 5 minutes
      setTimeout(() => {
        server.close();
        reject(new Error('Authentication timeout'));
      }, 5 * 60 * 1000);
    });
  }
}

export const twitterOAuth2 = new TwitterOAuth2();
