"""Domain exceptions for the messages module."""


class MessageError(Exception):
    """Base exception for message domain errors."""


class MessageValidationError(MessageError):
    """Raised when a message command violates domain constraints."""


class MessageNotFoundError(MessageError):
    """Hide whether an edit target is missing, deleted, or owned by another user."""


class MessageEditUnavailableError(MessageError):
    """Signal that repeated concurrent writes prevented an edit from committing."""


class ChannelStreamFencedError(MessageError):
    """Raised when attempting to write to a deleted or fenced channel stream."""


class SequenceAllocationError(MessageError):
    """Raised when sequence allocation fails due to concurrent modifications."""


class ChannelDeletionContractError(MessageError):
    """Raised when incoming channel deletion metadata violates the business contract."""
