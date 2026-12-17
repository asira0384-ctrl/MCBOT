# LumisBot v0.3.31 — Map描画システム再設計

## 更新手順
1. LumisBot-Update.zip の中身を、リポジトリの同じ場所へ上書き・追加してGitHubへpush。
2. Railwayの再デプロイ完了後、旧EXEを閉じて新しい LumisBot.exe を起動。
3. Railwayの環境変数・Volume・アカウント・Config（config/、%APPDATA%側の保存設定）はそのまま使えます。
4. `desktop-native/map-gpu.h` は使われなくなりました（残っていてもビルドに影響しません。不要なら削除してください）。

## 3D Map（新規実装）
- 受信済みチャンクの全ブロックからEXE側でメッシュを作成し、Direct3D 9（ハードウェア頂点処理・MSAA）で描画。
- 地形の上面だけでなく側面・崖・木・建物・水面を立体表示。水は半透明で、深いほど暗く表示。
- 光源と陰影：太陽方向による面ごとの明暗、空からの光の届き方（木の下・張り出しの下が暗い）、頂点AO、遠景のフォグ。
- カメラ：右ドラッグで自由回転、左ドラッグで地面に沿って移動、Shift＋左ドラッグで上下移動、ホイールでカーソル位置へズーム。
- Y座標の指定は不要。表示中心の地表高さを自動で追従します。
- 表示範囲に応じて最大6チャンク先まで読み込み、4チャンク以上先は2×2、6チャンク先は4×4に簡略化（LOD）。
- Homeで追従・角度・距離・断面をすべて初期状態に戻します。

## 4D Map（LumisBot独自モード、3Dとは別方式）
- Min Y〜Yの高度範囲にある全ブロックをボクセル表示（同色面をまとめる greedy meshing）。
- Section（X / Y / Z）で断面表示。ONにした時点の表示中心を基準に、カメラ側の半分を取り除いて切り口を明るく表示。
  Section Posでブロック単位に移動（4D表示中は地図の上にスライダー）、Section Flipで反対側を表示。
- Tiltを負の値にすると下から閲覧可能。Height Colorで高度別の色を重ねて階層を区別。
- 高度範囲の箱と断面の位置を線で表示。Hide Bedrock / Hide Ceiling / Hide Water / Hide Lava に対応。
- 受信していないセクションは描画せず、地形を生成・補完しません。

## Player表示
原因：BotとそのBot以外のPlayerは、「許可範囲の中にいる」かつ「その範囲の players に名前がある」場合だけAPIが返す設計で、
players をRailwayの環境変数のJSONでしか登録できなかったため、実質Bot自身しか表示されていませんでした（旧3D描画もBot自身だけを描いていました）。

- 許可範囲とMap Playersを World → StashHunter から登録できるようにしました（下記）。
- 2D・3D・4Dすべてで、Bot・Friend・Enemy・その他を色分けしたマーカーと名前を表示。
- 地図上で左クリック（ドラッグなし）すると、座標・関係・Botからの距離・最終確認時刻を表示。
- MidClickは他のPlayerのマーカーだけに反応（Bot自身は対象外）。
- 各Playerにディメンションを付与し、表示中と異なるディメンションのPlayerは描画しません。
- 表示されなかったPlayerは名前・座標を出さず、理由別の件数だけをDebugに記録（未登録 / 範囲外 / 古い情報 / 別ディメンション）。

## 許可範囲（スコープ）のGUI管理
- World → StashHunter に From X / From Z / To X / To Z / Map Players を入力し、Save Scope で保存。
  同じ座標で Delete Scope を押すと削除。選択中のBotが接続しているサーバー・ディメンションに保存されます。
- 保存先はRailway Volume上のストア（data）。所有者のみ操作でき、CSRF・座標検証・範囲チェックはバックエンドで実施。
- 従来の LUMIS_SURVEY_SCOPES も引き続き有効（GUIの範囲と合算）。
- 地形の記録（World Mapの recorded chunks）もこの範囲を使います。範囲が無いと記録されないため、以前の「0 recorded chunks」の主な原因でした。

## 描画パフォーマンス
- Railwayは地形データの配信のみ。メッシュ作成はEXEのバックグラウンドスレッド、描画はGPU。
- チャンクごとの頂点バッファをGPUにキャッシュし、回転・移動・ズームでは地形の再取得も再メッシュもしません。
- カメラが変わらない間は前回のフレームを再利用。視錐台の外のチャンクは描画しません。
- 0.5秒周期の差分取得（revision比較）は従来どおり。変更のあったチャンクだけ作り直します。
- Direct3Dの初期化に FPU_PRESERVE を指定（アプリ全体の倍精度計算を保護）。

## Debug（Export Debug → client.map）
mode / renderFps / recordedChunks / renderedChunks / meshedChunks / meshPending / playerMarkerCount / playersFromApi /
gpuRenderer / gpuCacheBytes / gpuCachedChunks / renderMs / uploadMs / renderErrors / lastRenderError / camera / section など。
サーバー側 terrain.status.playerFilter に非表示Playerの理由別件数。認証情報は出力しません。

## 検証
- バックエンド：全861件中751件成功。新規の map テスト5件（スコープ保存・更新・削除・永続化、所有者/CSRF、
  環境変数との併用、Player表示の許可判定と別ディメンション、半径6、記録範囲）はすべて成功。
  失敗109件は今回の変更前と完全に同じ一覧で、新しい失敗はありません（改名済み関数・旧URL・旧HTMLを前提にした古いテスト）。
- ネイティブ（Linux）：map-mesh.cpp で、3D/4Dメッシュ、LOD、未受信セクションを描かないこと、
  複数の高さの岩盤とネザー天井の Hide Bedrock、Hide Ceiling、断面・高度範囲、カメラ投影/レイ/視錐台を確認。
- Windows x64：LumisBot.exe をビルド。map-preview.exe（実際の MapFeed → メッシュスレッド → Direct3D 9 描画）を
  Wine上で実行し、3D・4D・ネザーのフレームを出力して確認。Wineのソフトウェア描画で 640×480 の回転時約28fps。
- 未検証：Windows実機・実GPUでの描画速度、実際のRailwayへログインした状態でのHUD操作（ドラッグ・回転・ズーム・クリック）、
  実サーバーで他のPlayerが表示されること、MidClickの実通信。
