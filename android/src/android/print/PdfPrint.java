package android.print;

import android.os.ParcelFileDescriptor;

import java.io.File;

/**
 * Сохраняет вывод любого {@link PrintDocumentAdapter} в PDF-файл.
 *
 * <p>Класс намеренно лежит в пакете {@code android.print}: конструкторы
 * {@link PrintDocumentAdapter.LayoutResultCallback} и
 * {@link PrintDocumentAdapter.WriteResultCallback} package-private, поэтому
 * создать их можно только из этого пакета. Такой приём позволяет обойтись без
 * системного диалога печати и сразу отдать готовый PDF в «Поделиться».
 */
public final class PdfPrint {
  public interface Listener {
    void onSuccess(File file);

    void onFailure(String message);
  }

  private final PrintAttributes attributes;
  private final Listener listener;

  public PdfPrint(PrintAttributes attributes, Listener listener) {
    this.attributes = attributes;
    this.listener = listener;
  }

  public void print(PrintDocumentAdapter adapter, File file) {
    final ParcelFileDescriptor descriptor;
    try {
      descriptor =
          ParcelFileDescriptor.open(
              file,
              ParcelFileDescriptor.MODE_CREATE
                  | ParcelFileDescriptor.MODE_READ_WRITE
                  | ParcelFileDescriptor.MODE_TRUNCATE);
    } catch (Exception error) {
      listener.onFailure("Не удалось создать PDF: " + error.getMessage());
      return;
    }

    adapter.onStart();
    adapter.onLayout(
        null,
        attributes,
        null,
        new PrintDocumentAdapter.LayoutResultCallback() {
          @Override
          public void onLayoutFinished(PrintDocumentInfo info, boolean changed) {
            int pageCount = info.getPageCount();
            PageRange[] pages =
                pageCount > 0
                    ? new PageRange[] {new PageRange(0, pageCount - 1)}
                    : new PageRange[] {PageRange.ALL_PAGES};
            adapter.onWrite(
                pages,
                descriptor,
                null,
                new PrintDocumentAdapter.WriteResultCallback() {
                  @Override
                  public void onWriteFinished(PageRange[] pagesWritten) {
                    closeQuietly(descriptor);
                    listener.onSuccess(file);
                  }

                  @Override
                  public void onWriteFailed(CharSequence error) {
                    closeQuietly(descriptor);
                    listener.onFailure("Не удалось создать PDF: " + error);
                  }

                  @Override
                  public void onWriteCancelled() {
                    closeQuietly(descriptor);
                    listener.onFailure("Создание PDF отменено");
                  }
                });
          }

          @Override
          public void onLayoutFailed(CharSequence error) {
            closeQuietly(descriptor);
            listener.onFailure("Не удалось сверстать PDF: " + error);
          }
        },
        null);
  }

  private static void closeQuietly(ParcelFileDescriptor descriptor) {
    try {
      descriptor.close();
    } catch (Exception ignored) {
      // Дескриптор уже закрыт.
    }
  }
}
