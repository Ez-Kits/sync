package org.ezkits.sync.reactnative;

import com.facebook.react.bridge.ReactApplicationContext;
import java.io.File;
import org.ezkits.sync.ffi.Bridge;
import org.ezkits.sync.ffi.BridgeListener;

/**
 * Carries messages between JavaScript and the engine. In Java, so that it builds with the Kotlin of
 * any app.
 */
public final class EzSyncModule extends NativeEzSyncSpec implements BridgeListener {
  private final Bridge bridge;

  public EzSyncModule(ReactApplicationContext context) {
    super(context);
    // Where the Kotlin library keeps them too.
    File folder = context.getDatabasePath("ezsync.db").getParentFile();
    folder.mkdirs();
    bridge = new Bridge(folder.getPath(), this);
  }

  @Override
  public void send(String message) {
    bridge.send(message);
  }

  /** From the engine, on its thread. */
  @Override
  public void onMessage(String message) {
    emitOnMessage(message);
  }

  /** The app reloads its JavaScript, or closes. */
  @Override
  public void invalidate() {
    bridge.shutdown();
    super.invalidate();
  }
}
