# Xbox Friends / World Browser 7.13

## 更新方法
1. この差分ZIPを元の MCBOT-main のルートで展開して上書きする。
2. GitHub に同じパスで上書きし Railway を再デプロイする。
3. Windows で Zig がインストール済みなら desktop-native/build.cmd を実行する。生成される Asira-Native-7.13.exe を、現在のEXEと同じフォルダに置く（config フォルダを移動・削除しない）。Zig がない場合は https://ziglang.org/download/ から用意する。
4. Botを切断した状態にして Control → Xbox Friends を開く。Microsoft Login は済ませておく。手動参加だけにする場合は Auto Join をOFF、Save、Refresh Worlds を押す。Gamertag は手動一覧のみなら空欄可。ワールド名のボタンを押すと選択したワールドに参加する。
5. 1.21.2 は Launch Pilot 横の既存の選択を維持する。相手のゲーム版・ネットワーク方式との互換性は必要。

## 修正
- PeopleHub が空でも、指定ゲーマータグ/XUID に対する Social API の確認を追加。空レスポンスだけで既存の確認済みXUIDを消さない。
- フレンド確認とワールド検索を分離。候補の複数表示、個別選択、再取得、存在しなくなった候補の拒否。
- サービスが返す ownerXuid を利用し、ワールドの所有者を指定フレンドと偽らない。許可されたフレンド一覧からフレンドのフレンドの活動を検索（最大8人の直接フレンド、最大100件の候補）。実際の参加権限はXbox/ホスト側の判断に従う。
- Xbox Presence 更新要求と状態確認を追加。Debug にHTTP結果・候補を表示する。
- ワールド接続で通常サーバーのポートが未定義になり初期化が失敗する問題を修正。
- 既存の Auto Approve / Auto Join は維持。手動参加の場合は Auto Join OFF。旧EXEの Join World は候補が1件の場合のみ利用可能。新しい一覧は新EXEが必要。

## 検証状況
Node のモックテスト 5 件成功。実アカウント・実ワールド・Railway上での動作は未検証。実際のXbox APIの可視性や許可条件により候補が取得できない可能性あり。Windows用コンパイラが実行環境に存在しないためEXEは未ビルド。既存の設定ファイルは変更していない。
