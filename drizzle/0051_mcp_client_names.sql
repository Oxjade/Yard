-- Until 0051 the only callbacks a client could register were Claude's, so every client registered so far is Claude. Its name is now the app its callbacks belong to, never the client_name it sent.
UPDATE "mcp_clients" SET "name" = 'Claude';
