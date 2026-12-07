package ru.netla.attendance;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Vibrator;
import android.print.PdfPrint;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;

public class MainActivity extends Activity {
  private static final String TAG = "AttendanceWeb";
  private static final int FILE_CHOOSER_REQUEST = 1001;
  private static final int NOTIFICATION_PERMISSION_REQUEST = 1002;
  private static final String CHANNEL_ID = "reminders";
  private static final String PREFS = "attendance_app";
  private static final String PREF_NOTIFICATION_ASKED = "notification_asked";
  private static final String PREF_SYSTEM_BG = "system_bar_background";
  private static final String PREF_SYSTEM_DARK = "system_bar_dark";
  private static final String DATA_FILE = "attendance-data.json";
  private static final String PREV_FILE = "attendance-data.prev.json";
  private static final String BACKUP_PREFIX = "attendance-backup-";
  private static final int MAX_DAILY_BACKUPS = 14;

  private WebView webView;
  private ValueCallback<Uri[]> fileChooserCallback;

  @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);

    // Канал создаём заранее: так Android не потеряет важность и звук уведомлений.
    ReminderNotifier.ensureChannel(this);

    webView = new WebView(this);
    webView.setBackgroundColor(0xFFF3F5FB);
    setContentView(webView);
    setupSystemBars();

    WebSettings settings = webView.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setDatabaseEnabled(true);
    settings.setAllowFileAccess(true);
    settings.setAllowContentAccess(true);
    settings.setAllowFileAccessFromFileURLs(true);
    settings.setAllowUniversalAccessFromFileURLs(true);
    settings.setBuiltInZoomControls(false);
    settings.setDisplayZoomControls(false);
    settings.setSupportZoom(false);
    settings.setTextZoom(100);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setJavaScriptCanOpenWindowsAutomatically(false);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      settings.setForceDark(WebSettings.FORCE_DARK_OFF);
    }

    if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      WebView.setWebContentsDebuggingEnabled(true);
    }
    webView.addJavascriptInterface(new AndroidBridge(), "AndroidApp");

    webView.setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, String url) {
            if (url.startsWith("file://")) return false;
            if (url.startsWith("http://") || url.startsWith("https://")) {
              try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
              } catch (Exception ignored) {
                // Нет приложения, которое может открыть ссылку.
              }
            }
            return true;
          }

          @Override
          public void onPageFinished(WebView view, String url) {
            // Обработчик системного «назад» регистрирует React-приложение.
          }
        });

    webView.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public boolean onShowFileChooser(
              WebView view,
              ValueCallback<Uri[]> filePathCallback,
              FileChooserParams fileChooserParams) {
            if (fileChooserCallback != null) {
              fileChooserCallback.onReceiveValue(null);
            }
            fileChooserCallback = filePathCallback;
            try {
              Intent intent = fileChooserParams.createIntent();
              startActivityForResult(intent, FILE_CHOOSER_REQUEST);
              return true;
            } catch (Exception error) {
              fileChooserCallback = null;
              Toast.makeText(
                      MainActivity.this,
                      "Не удалось открыть выбор файла",
                      Toast.LENGTH_SHORT)
                  .show();
              return false;
            }
          }

          @Override
          public boolean onConsoleMessage(ConsoleMessage message) {
            Log.d(TAG, message.message() + " @" + message.sourceId() + ":" + message.lineNumber());
            return true;
          }
        });

    requestNotificationPermissionIfNeeded();
    webView.loadUrl("file:///android_asset/www/index.html");
  }

  private void setupSystemBars() {
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    String background = prefs.getString(PREF_SYSTEM_BG, "#F3F5FB");
    boolean dark = prefs.getBoolean(PREF_SYSTEM_DARK, false);
    applySystemBars(background, dark);
  }

  /** Красит системные панели в фон текущей темы, чтобы не было белых полос. */
  private void applySystemBars(String background, boolean dark) {
    try {
      int color;
      try {
        color = Color.parseColor(background == null ? "" : background.trim());
      } catch (Exception error) {
        color = dark ? 0xFF0B1120 : 0xFFF3F5FB;
      }

      Window window = getWindow();
      window.setStatusBarColor(color);
      window.setNavigationBarColor(color);
      if (webView != null) webView.setBackgroundColor(color);

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        WindowInsetsController controller = window.getInsetsController();
        if (controller != null) {
          int mask =
              WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                  | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
          controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
        }
      } else {
        View decor = window.getDecorView();
        int flags = decor.getSystemUiVisibility();
        int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          lightFlags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        flags = dark ? (flags & ~lightFlags) : (flags | lightFlags);
        decor.setSystemUiVisibility(flags);
      }
    } catch (Exception ignored) {
      // Оформление системных панелей не критично для работы приложения.
    }
  }

  private void requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= 33) {
      if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
          != PackageManager.PERMISSION_GRANTED) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!prefs.getBoolean(PREF_NOTIFICATION_ASKED, false)) {
          prefs.edit().putBoolean(PREF_NOTIFICATION_ASKED, true).apply();
          requestPermissions(
              new String[] {android.Manifest.permission.POST_NOTIFICATIONS},
              NOTIFICATION_PERMISSION_REQUEST);
        }
      }
    }
  }

  private String notificationPermissionState() {
    if (Build.VERSION.SDK_INT < 33) return "granted";
    if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
        == PackageManager.PERMISSION_GRANTED) {
      return "granted";
    }
    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    return prefs.getBoolean(PREF_NOTIFICATION_ASKED, false) ? "denied" : "default";
  }

  @Override
  protected void onResume() {
    super.onResume();
    // Пользователь мог вернуться из системных настроек — обновляем статусы в интерфейсе.
    emitReliabilityState();
  }

  @Override
  public void onRequestPermissionsResult(
      int requestCode, String[] permissions, int[] grantResults) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
      emitReliabilityState();
    }
  }

  /** Передаёт в JavaScript свежие статусы разрешений для фоновых напоминаний. */
  private void emitReliabilityState() {
    runOnUiThread(
        () -> {
          if (webView == null) return;
          String quoted =
              JSONObject.quote(ReliabilityManager.getState(getApplicationContext()));
          webView.evaluateJavascript(
              "window.__onReliabilityEvent && window.__onReliabilityEvent(" + quoted + ");", null);
        });
  }

  @Override
  public void onBackPressed() {
    if (webView == null) {
      super.onBackPressed();
      return;
    }
    webView.evaluateJavascript(
        "(function(){try{if(window.__androidBack){return window.__androidBack();}return false;}catch(e){return false;}})()",
        value -> {
          if (!"true".equals(value)) {
            finish();
          }
        });
  }

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode == FILE_CHOOSER_REQUEST) {
      if (fileChooserCallback != null) {
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
          if (data.getClipData() != null) {
            int count = data.getClipData().getItemCount();
            result = new Uri[count];
            for (int i = 0; i < count; i += 1) {
              result[i] = data.getClipData().getItemAt(i).getUri();
            }
          } else if (data.getData() != null) {
            result = new Uri[] {data.getData()};
          }
        }
        fileChooserCallback.onReceiveValue(result);
        fileChooserCallback = null;
      }
      return;
    }
    super.onActivityResult(requestCode, resultCode, data);
  }

  @Override
  protected void onDestroy() {
    if (webView != null) {
      webView.removeJavascriptInterface("AndroidApp");
      webView.destroy();
      webView = null;
    }
    super.onDestroy();
  }

  private class AndroidBridge {
    /** Сохраняет копию данных в приватном хранилище приложения. */
    @JavascriptInterface
    public void saveDataSnapshot(String json) {
      DataVault.save(getApplicationContext(), json, false);
    }

    /** Принудительно создаёт снимок данных (кнопка в настройках). */
    @JavascriptInterface
    public void backupDataNow(String json) {
      DataVault.save(getApplicationContext(), json, true);
    }

    /** Последняя целая копия данных или пустая строка. */
    @JavascriptInterface
    public String getDataSnapshot() {
      return DataVault.readLatest(getApplicationContext());
    }

    /** Сведения о хранилище копий в формате JSON. */
    @JavascriptInterface
    public String getDataVaultInfo() {
      return DataVault.info(getApplicationContext());
    }

    /** Список снимков данных в формате JSON. */
    @JavascriptInterface
    public String listDataBackups() {
      return DataVault.listBackups(getApplicationContext());
    }

    /** Читает снимок данных по имени файла. */
    @JavascriptInterface
    public String readDataBackup(String name) {
      return DataVault.readBackup(getApplicationContext(), name);
    }

    /** Переносит старые JSON-копии из «Загрузок» в приватное хранилище. */
    @JavascriptInterface
    public String migrateLegacyBackups() {
      return LegacyBackupMigration.run(getApplicationContext());
    }

    @JavascriptInterface
    public void saveFile(String filename, String mime, String content) {
      saveTextFile(filename, mime, content);
    }

    @JavascriptInterface
    public void shareFile(String filename, String mime, String content) {
      shareTextFile(filename, mime, content);
    }

    @JavascriptInterface
    public void sharePdf(String filename, String html, boolean landscape) {
      shareHtmlAsPdf(filename, html, landscape);
    }

    @JavascriptInterface
    public void notify(String title, String body) {
      showNotification(title, body);
    }

    /** Сохраняет настройки напоминаний и планирует системные будильники Android. */
    @JavascriptInterface
    public void scheduleReminders(
        boolean enabled, String timesJson, String weekdaysJson, String groupName) {
      ReminderScheduler.saveAndSchedule(
          getApplicationContext(), enabled, timesJson, weekdaysJson, groupName);
    }

    /** Синхронизирует цвет статус-бара и панели навигации с темой приложения. */
    @JavascriptInterface
    public void setSystemBars(String background, boolean dark) {
      runOnUiThread(
          () -> {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            prefs
                .edit()
                .putString(PREF_SYSTEM_BG, background)
                .putBoolean(PREF_SYSTEM_DARK, dark)
                .apply();
            applySystemBars(background, dark);
          });
    }

    @JavascriptInterface
    public void printPage() {
      runOnUiThread(
          () -> {
            if (webView == null) return;
            try {
              PrintManager printManager = (PrintManager) getSystemService(PRINT_SERVICE);
              String jobName = "Ведомость посещаемости";
              PrintAttributes attributes =
                  new PrintAttributes.Builder()
                      .setMediaSize(PrintAttributes.MediaSize.ISO_A4.asLandscape())
                      .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                      .build();
              printManager.print(
                  jobName, webView.createPrintDocumentAdapter(jobName), attributes);
            } catch (Exception error) {
              Toast.makeText(
                      MainActivity.this,
                      "Не удалось открыть печать: " + error.getMessage(),
                      Toast.LENGTH_LONG)
                  .show();
            }
          });
    }

    @JavascriptInterface
    public String notificationPermission() {
      return notificationPermissionState();
    }

    @JavascriptInterface
    public void requestNotificationPermission() {
      runOnUiThread(
          () -> {
            if (Build.VERSION.SDK_INT >= 33) {
              SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
              prefs.edit().putBoolean(PREF_NOTIFICATION_ASKED, true).apply();
              if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                  != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                    new String[] {android.Manifest.permission.POST_NOTIFICATIONS},
                    NOTIFICATION_PERMISSION_REQUEST);
              }
            }
          });
    }

    /** Короткая вибрация для тактильного отклика перетаскивания нижнего меню. */
    @JavascriptInterface
    public void vibrate(int milliseconds) {
      try {
        Vibrator vibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
        if (vibrator != null && vibrator.hasVibrator()) {
          vibrator.vibrate(Math.max(1, Math.min(40, milliseconds)));
        }
      } catch (Exception ignored) {
        // Вибрация не критична.
      }
    }

    @JavascriptInterface
    public String getAppVersion() {
      return UpdateManager.getVersionJson(getApplicationContext());
    }

    @JavascriptInterface
    public String getUpdateState() {
      return UpdateManager.getState(getApplicationContext());
    }

    @JavascriptInterface
    public void checkUpdate(String manifestUrl) {
      UpdateManager.check(getApplicationContext(), manifestUrl, MainActivity.this::emitOtaState);
    }

    @JavascriptInterface
    public void downloadUpdate(boolean installAfterDownload) {
      UpdateManager.download(
          getApplicationContext(), installAfterDownload, MainActivity.this::emitOtaState);
    }

    @JavascriptInterface
    public void installUpdate() {
      runOnUiThread(
          () -> UpdateManager.install(getApplicationContext(), MainActivity.this::emitOtaState));
    }

    @JavascriptInterface
    public void openUpdatePermission() {
      runOnUiThread(
          () -> UpdateManager.openInstallPermission(getApplicationContext()));
    }

    /** Статусы уведомлений, точных будильников и ограничений батареи в формате JSON. */
    @JavascriptInterface
    public String getReliabilityState() {
      return ReliabilityManager.getState(getApplicationContext());
    }

    @JavascriptInterface
    public void requestExactAlarms() {
      runOnUiThread(
          () -> ReliabilityManager.requestExactAlarmPermission(MainActivity.this));
    }

    @JavascriptInterface
    public void requestBatteryExemption() {
      runOnUiThread(
          () -> ReliabilityManager.requestBatteryOptimizationExemption(MainActivity.this));
    }

    @JavascriptInterface
    public void openBatterySettings() {
      runOnUiThread(() -> ReliabilityManager.openBatterySettings(MainActivity.this));
    }

    @JavascriptInterface
    public void openAutostartSettings() {
      runOnUiThread(() -> ReliabilityManager.openAutostartSettings(MainActivity.this));
    }

    @JavascriptInterface
    public void openAppSettings() {
      runOnUiThread(() -> ReliabilityManager.openAppSettings(MainActivity.this));
    }

    @JavascriptInterface
    public void openNotificationSettings() {
      runOnUiThread(() -> ReliabilityManager.openNotificationSettings(MainActivity.this));
    }

    /** Показывает проверочное уведомление сразу. */
    @JavascriptInterface
    public boolean testNotificationNow() {
      return ReminderNotifier.showTest(getApplicationContext());
    }

    /** Показывает проверочное уведомление через несколько секунд — можно закрыть приложение. */
    @JavascriptInterface
    public void testNotificationDelayed(int seconds) {
      ReminderScheduler.scheduleTest(getApplicationContext(), seconds);
    }
  }

  /** Передаёт состояние OTA-загрузчика в JavaScript. */
  private void emitOtaState(String json) {
    runOnUiThread(
        () -> {
          if (webView == null) return;
          String quoted = JSONObject.quote(json == null ? "{}" : json);
          webView.evaluateJavascript(
              "window.__onOtaEvent && window.__onOtaEvent(" + quoted + ");", null);
        });
  }

  private void shareTextFile(String filename, String mime, String content) {
    runOnUiThread(
        () -> {
          try {
            String safeName =
                filename == null || filename.trim().isEmpty()
                    ? "Посещаемость.csv"
                    : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
            String safeMime =
                mime == null || mime.trim().isEmpty() ? "text/csv" : mime;
            File dir = new File(getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
              throw new IllegalStateException("не удалось создать папку");
            }
            File file = new File(dir, safeName);
            byte[] bytes =
                content == null ? new byte[0] : content.getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream out = new FileOutputStream(file)) {
              out.write(bytes);
            }

            Uri uri = ReportFileProvider.uriFor(safeName);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(safeMime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, safeName);
            send.putExtra(Intent.EXTRA_TITLE, safeName);
            // newUri, а не newRawUri: некоторые приложения читают MIME и имя
            // только из ClipData. Без типа они могут открыть HTML как текст.
            send.setClipData(ClipData.newUri(getContentResolver(), safeName, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(send, "Отправить отчёт");
            chooser.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(chooser);
          } catch (Exception error) {
            Toast.makeText(
                    MainActivity.this,
                    "Не удалось отправить файл: " + error.getMessage(),
                    Toast.LENGTH_LONG)
                .show();
          }
        });
  }

  private void shareHtmlAsPdf(String filename, String html, boolean landscape) {
    runOnUiThread(
        () -> {
          if (isFinishing() || isDestroyed()) return;
          final String safeName = safePdfName(filename);
          String source = html == null ? "" : html;
          if (!source.isEmpty() && source.charAt(0) == '\uFEFF') {
            source = source.substring(1);
          }

          final WebView pdfView = new WebView(this);
          pdfView.setBackgroundColor(Color.WHITE);
          WebSettings settings = pdfView.getSettings();
          settings.setJavaScriptEnabled(false);
          settings.setBlockNetworkLoads(true);

          final FrameLayout host = new FrameLayout(this);
          host.setAlpha(0f);
          host.addView(pdfView, new FrameLayout.LayoutParams(1, 1));
          addContentView(host, new ViewGroup.LayoutParams(1, 1));

          final String content = source;
          pdfView.setWebViewClient(
              new WebViewClient() {
                @Override
                public void onPageFinished(WebView view, String url) {
                  view.postDelayed(
                      () -> createPdfAndShare(view, host, safeName, landscape), 350);
                }
              });
          pdfView.loadDataWithBaseURL(null, content, "text/html", "UTF-8", null);
        });
  }

  private void createPdfAndShare(
      WebView view, View host, String safeName, boolean landscape) {
    File dir = new File(getCacheDir(), "share");
    if (!dir.exists() && !dir.mkdirs()) {
      finishPdfView(view, host);
      showPdfError("Не удалось создать папку для PDF");
      return;
    }

    File file = new File(dir, safeName);
    PrintAttributes attributes =
        new PrintAttributes.Builder()
            .setMediaSize(
                landscape
                    ? PrintAttributes.MediaSize.ISO_A4.asLandscape()
                    : PrintAttributes.MediaSize.ISO_A4)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
            .setResolution(new PrintAttributes.Resolution("pdf", "pdf", 300, 300))
            .build();

    PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(safeName);
    new PdfPrint(
            attributes,
            new PdfPrint.Listener() {
              @Override
              public void onSuccess(File pdf) {
                runOnUiThread(
                    () -> {
                      finishPdfView(view, host);
                      if (pdf.length() <= 0) {
                        showPdfError("PDF получился пустым");
                        return;
                      }
                      sharePdfFile(pdf);
                    });
              }

              @Override
              public void onFailure(String message) {
                runOnUiThread(
                    () -> {
                      finishPdfView(view, host);
                      showPdfError(message);
                    });
              }
            })
        .print(adapter, file);
  }

  private void finishPdfView(WebView view, View host) {
    try {
      ViewGroup parent = (ViewGroup) host.getParent();
      if (parent != null) parent.removeView(host);
    } catch (Exception ignored) {
      // Родитель уже уничтожен.
    }
    try {
      view.destroy();
    } catch (Exception ignored) {
      // WebView уже уничтожен.
    }
  }

  private void showPdfError(String message) {
    Toast.makeText(
            MainActivity.this,
            message == null || message.trim().isEmpty()
                ? "Не удалось создать PDF"
                : message,
            Toast.LENGTH_LONG)
        .show();
  }

  private void sharePdfFile(File file) {
    try {
      Uri uri = ReportFileProvider.uriFor(file.getName());
      Intent send = new Intent(Intent.ACTION_SEND);
      send.setType("application/pdf");
      send.putExtra(Intent.EXTRA_STREAM, uri);
      send.putExtra(Intent.EXTRA_SUBJECT, file.getName());
      send.putExtra(Intent.EXTRA_TITLE, file.getName());
      send.setClipData(ClipData.newUri(getContentResolver(), file.getName(), uri));
      send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

      Intent chooser = Intent.createChooser(send, "Отправить отчёт");
      chooser.addFlags(
          Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      startActivity(chooser);
    } catch (Exception error) {
      showPdfError("Не удалось отправить PDF: " + error.getMessage());
    }
  }

  private String safePdfName(String filename) {
    String name =
        filename == null || filename.trim().isEmpty()
            ? "Посещаемость.pdf"
            : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
    if (!name.toLowerCase(Locale.US).endsWith(".pdf")) {
      name = name.replaceFirst("(?i)\\.html?$", "") + ".pdf";
    }
    return name;
  }

  private void saveTextFile(String filename, String mime, String content) {
    runOnUiThread(
        () -> {
          String safeName =
              filename == null || filename.trim().isEmpty()
                  ? "Посещаемость.txt"
                  : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
          String safeMime = mime == null || mime.trim().isEmpty() ? "text/plain" : mime;
          byte[] bytes =
              content == null ? new byte[0] : content.getBytes(StandardCharsets.UTF_8);
          try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
              ContentValues values = new ContentValues();
              values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
              values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
              values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
              Uri uri =
                  getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
              if (uri == null) throw new IllegalStateException("не удалось создать файл");
              try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) throw new IllegalStateException("нет доступа к файлу");
                out.write(bytes);
              }
              Toast.makeText(
                      this, "Сохранено в «Загрузки»: " + safeName, Toast.LENGTH_LONG)
                  .show();
            } else {
              File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
              if (dir == null) dir = getFilesDir();
              if (!dir.exists() && !dir.mkdirs()) {
                throw new IllegalStateException("не удалось создать папку");
              }
              File file = new File(dir, safeName);
              try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
              }
              Toast.makeText(this, "Сохранено: " + file.getAbsolutePath(), Toast.LENGTH_LONG)
                  .show();
            }
          } catch (Exception error) {
            Toast.makeText(
                    this,
                    "Не удалось сохранить файл: " + error.getMessage(),
                    Toast.LENGTH_LONG)
                .show();
          }
        });
  }

  private void showNotification(String title, String body) {
    ReminderNotifier.showMessage(
        getApplicationContext(),
        title == null ? "Посещаемость" : title,
        body == null ? "" : body,
        1001);
  }
}
