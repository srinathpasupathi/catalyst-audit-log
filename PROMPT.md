# Setup prompt

Open this folder in a coding agent on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this audit log in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
3. Run npm run setup and npm test. Stop if a test fails.
4. Run catalyst init for that project. Keep the existing catalyst.json.
5. Create the table AuditEvents exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that seq and event_id are unique columns, and that the App User role has no permissions on the table.
6. Ask me to run npm run new-key twice in my own terminal, to keep both keys in my password manager, and to give you only the two hashes. Copy functions/audit_log/catalyst-config.example.json to catalyst-config.json in the same folder and put the hashes in. Do not commit it.
7. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:audit_log
8. Give me the curl commands to add one test event, find it and call /verify. Tell me first that the test event stays in the log for good.
9. Explain in three sentences what the hash chain does not prove. Then ask me where the checkpoint file should live and who can change it, and help me run npm run checkpoint there on a schedule.
```
