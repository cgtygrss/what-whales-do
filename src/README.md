# 🐋 What Whales Do - Refactored Architecture

A production-ready Solana whale tracker bot with Clean Architecture.

## 📁 Project Structure

```
src-new/
├── core/                    # Domain layer (pure business logic)
│   ├── entities/            # Domain entities (Whale, Transaction)
│   ├── interfaces/          # Contracts/Ports (repositories, services)
│   ├── use-cases/           # Application business rules
│   └── events/              # Domain events & Event Bus
│
├── infrastructure/          # External adapters (implementations)
│   ├── database/            # MongoDB implementation
│   │   ├── models/          # Mongoose schemas
│   │   ├── repositories/    # Repository implementations
│   │   └── connection.ts    # Database connection
│   ├── blockchain/          # Helius/Solana adapters
│   ├── notifications/       # Twitter, Telegram adapters
│   ├── config/              # Configuration management
│   └── container/           # Dependency Injection container
│
├── application/             # Application layer
│   └── services/            # Application orchestration
│
├── presentation/            # Entry points / UI
│   └── bot/                 # Telegram bot commands
│
├── shared/                  # Shared utilities
│   ├── errors/              # Custom error classes
│   ├── utils/               # Utility functions
│   └── types/               # Shared TypeScript types
│
└── index.ts                 # Main entry point
```

## 🏗️ Architecture Principles

### Clean Architecture
- **Independence from frameworks**: Business logic doesn't depend on external libraries
- **Testability**: Business rules can be tested without UI, database, or any external element
- **Independence from UI**: UI can change without changing the rest of the system
- **Independence from database**: MongoDB can be swapped for any other database
- **Independence from external services**: Twitter/Telegram can be replaced without affecting business logic

### Dependency Injection
All dependencies are injected through a central container, making the system:
- Easier to test (mock dependencies)
- More flexible (swap implementations)
- Easier to maintain

### Event-Driven Architecture
Domain events allow loose coupling between components:
- `TransactionReceivedEvent` - When new transactions arrive
- `WhaleDetectedEvent` - When a whale is identified
- `AlertTriggeredEvent` - When an alert should be sent
- `TweetPostedEvent` - When a tweet is successfully posted

## 🚀 Getting Started

### Prerequisites
- Node.js >= 18
- MongoDB instance
- Helius API key
- Twitter API credentials (optional)
- Telegram Bot token (optional)

### Installation

```bash
# Install dependencies
npm install

# Copy environment file
cp .env.example .env

# Edit .env with your credentials
```

### Running

```bash
# Development (with new architecture)
npm run dev:new

# Build
npm run build:new

# Production
npm run start:new
```

## 🔧 Configuration

All configuration is managed through environment variables:

```env
# Helius (Required)
HELIUS_API_KEY=your_key
HELIUS_RPC_URL=https://mainnet.helius-rpc.com/?api-key=your_key

# MongoDB (Required)
MONGO_URI=mongodb://localhost:27017

# Twitter (Optional)
TWITTER_ENABLED=false
TWITTER_API_KEY=
TWITTER_API_SECRET=
TWITTER_ACCESS_TOKEN=
TWITTER_ACCESS_SECRET=

# Telegram (Optional)
TELEGRAM_ENABLED=false
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

# Whale Detection
WHALE_THRESHOLD_SOL=500
WHALE_THRESHOLD_USD=100000
ALERT_THRESHOLD_USD=50000

# Bot Settings
DRY_RUN=false
LOG_LEVEL=info
```

## 📝 Key Improvements Over Original

1. **Dependency Injection**: All services are injected, not imported directly
2. **Interface-Based Programming**: All dependencies use interfaces, not concrete types
3. **Event-Driven**: Components communicate via events, not direct calls
4. **Domain Entities**: Rich domain objects with business logic
5. **Use Cases**: Clear, testable business operations
6. **Error Handling**: Centralized, typed error classes
7. **Result Type**: Explicit success/failure returns instead of exceptions
8. **Separation of Concerns**: Each layer has a single responsibility
9. **Testability**: Easy to mock dependencies and test in isolation

## 🧪 Testing (Future)

The architecture supports easy testing:

```typescript
// Example: Testing ProcessTransactionsUseCase
const mockWhaleRepo = { findByAddress: jest.fn(), save: jest.fn() };
const mockTxRepo = { exists: jest.fn(), save: jest.fn() };
const mockBlockchain = { getWalletPortfolio: jest.fn() };
const mockEventBus = { publish: jest.fn() };

const useCase = new ProcessTransactionsUseCase(
    mockWhaleRepo,
    mockTxRepo,
    mockBlockchain,
    mockEventBus,
    config
);

// Now test without any real infrastructure
```

## 📚 Architecture Layers

### Core Layer
Contains pure business logic with no external dependencies.
- **Entities**: Business objects with behavior
- **Interfaces**: Contracts that infrastructure must implement
- **Use Cases**: Single-purpose business operations
- **Events**: Domain events for loose coupling

### Infrastructure Layer
Implements interfaces defined in the core layer.
- **Database**: MongoDB with Mongoose
- **Blockchain**: Helius API integration
- **Notifications**: Twitter and Telegram services
- **Container**: Dependency injection

### Application Layer
Orchestrates use cases and manages application flow.
- **ApplicationService**: Main bot orchestration

### Presentation Layer
Handles external input/output.
- **Bot**: Telegram command handlers

## 🔄 Migration from Old Architecture

To migrate from the old `src/` to the new `src-new/`:

1. Update `tsconfig.json` to point to `src-new`
2. Update `package.json` scripts
3. Test thoroughly
4. Remove old `src/` directory

The new architecture maintains all existing functionality while improving:
- Code organization
- Testability
- Maintainability
- Extensibility
