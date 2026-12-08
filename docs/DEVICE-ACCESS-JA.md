# Asira 端末認証

1. RailwayのMCBOTサービスで、データディレクトリを永続ボリュームにマウントする。デフォルトでは `RAILWAY_VOLUME_MOUNT_PATH` を使用する。コンテナは1レプリカで運用する。
2. 管理キーをローカルで生成し、Railway Variablesの `ASIRA_ADMIN_KEY` に設定する。管理キーは管理EXEに入力する本人だけが保管する。

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. Discordから発行したい場合は、招待専用の新規アプリを作り、Botトークンを `ASIRA_INVITE_DISCORD_TOKEN`、本人のDiscordユーザーIDを `ASIRA_INVITE_DISCORD_OWNER_ID` に設定する。Botを招待したサーバーで `/createsigncode userid:Fusei` または `/csc userid:Fusei` が使える。管理EXEだけで発行する場合、両方の変数は省略できる。
4. Railway差分をMCBOTに上書きし、GitHubにアップロードして再デプロイする。旧デプロイや別サービスで動く旧Botが残っている場合は止める。

## 初回登録

1. 利用者は `Asira-Device.exe` で `Request device approval` を押し、`Copy Device ID` からIDを管理者に送る。PCの表示名は任意で入力できる。`Use this PC name and request approval` を押せばWindowsのPC名を登録する。
2. 管理者は `Asira-Admin.exe` で管理キー、Account ID、Device IDを入力して `approve` を押す。次に `invite` を押し、表示されたコードを本人に渡す。
3. 利用者はコードを入力して `Create account / Renew` を押す。端末承認後、EXEを開き直すと自動ログインする。7日後は同じID用の新しいコードで更新する。

本人の操作用IDには `Asira` を使用する。管理EXEの管理キーと、一般向けの招待コードは別々に扱う。招待は発行から24時間有効で、一度使うと失効する。

管理EXEでは `audit` から登録端末と操作記録を確認できる。表示を開くと5秒ごとに更新する。Device IDを指定して `revoke` を押すと、対象端末の新規操作をサーバーで即時拒否する。最終ログインは端末のセッション更新時にも更新される。EXEの削除や未起動をリモートで区別する仕組みは含まない。
